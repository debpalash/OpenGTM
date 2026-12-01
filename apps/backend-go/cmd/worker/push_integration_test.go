//go:build integration

package main

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/collect"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/collectledger"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/push"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/queue"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

const pushWS = "push-worker-ws"

type notified struct {
	WS string
	E  push.Event
}

type recordingNotifier struct{ got []notified }

func (r *recordingNotifier) Notify(ws string, e push.Event) { r.got = append(r.got, notified{ws, e}) }

// pushRun creates a pending run (collection_jobs row) and returns the claim of its queue job.
func pushRun(t *testing.T, pool *pgxpool.Pool, id, query string) *queue.Claim {
	t.Helper()
	ctx := context.Background()
	inWS := func(fn func(tx pgx.Tx) error) {
		t.Helper()
		if err := tenancy.InWorkspace(ctx, pool, pushWS, fn); err != nil {
			t.Fatal(err)
		}
	}
	inWS(func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `DELETE FROM collection_jobs WHERE id = $1`, id); err != nil {
			return err
		}
		return collectledger.Create(ctx, tx, pushWS, id, query, "market_search", "{}", time.Now().UTC())
	})
	t.Cleanup(func() {
		c := context.Background()
		_ = tenancy.InWorkspace(c, pool, pushWS, func(tx pgx.Tx) error {
			_, err := tx.Exec(c, `DELETE FROM collection_jobs WHERE id = $1`, id)
			return err
		})
	})
	payload, _ := json.Marshal(map[string]string{"job_id": id, "query": query, "workspace_id": pushWS, "slug": "s"})
	return &queue.Claim{ID: 1, Type: collect.JobTypeCollect, WorkspaceID: pushWS, Payload: payload}
}

func setRun(t *testing.T, pool *pgxpool.Pool, id, status string) {
	t.Helper()
	ctx := context.Background()
	if err := tenancy.InWorkspace(ctx, pool, pushWS, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE collection_jobs SET status = $2 WHERE id = $1`, id, status)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

// wiredRuns wires run notifications around a stand-in collect handler and returns the wrapped handler and the
// wrapped failure hook, as the worker's dispatch and the queue would call them.
func wiredRuns(t *testing.T, pool *pgxpool.Pool, n runNotifier, handler runner) (runner, queue.FailureHook) {
	t.Helper()
	collect.RegisterFailureHook(pool)
	t.Cleanup(func() { queue.RegisterFailureHook(collect.JobTypeCollect, nil) })
	handlers := map[string]runner{collect.JobTypeCollect: handler}
	notifyCollectRuns(pool, n, handlers)
	var hook queue.FailureHook
	queue.WrapFailureHook(collect.JobTypeCollect, func(cur queue.FailureHook) queue.FailureHook { hook = cur; return cur })
	if hook == nil {
		t.Fatal("no failure hook registered for collect jobs")
	}
	return handlers[collect.JobTypeCollect], hook
}

func TestARunThatEndsNotifiesTheWorkspaceOnce(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ctx := context.Background()
	rec := &recordingNotifier{}
	// The stand-in pipeline ends the run the way the payload's query says.
	run, _ := wiredRuns(t, pool, rec, func(_ context.Context, c *queue.Claim) error {
		var p struct {
			JobID string `json:"job_id"`
			Query string `json:"query"`
		}
		_ = json.Unmarshal(c.Payload, &p)
		switch p.Query {
		case "finishes":
			setRun(t, pool, p.JobID, "done")
		case "blocked":
			setRun(t, pool, p.JobID, "failed")
		case "errors":
			return errors.New("search backend unavailable")
		}
		return nil
	})

	done := pushRun(t, pool, "push-run-done", "finishes")
	if err := run(ctx, done); err != nil {
		t.Fatal(err)
	}
	want := []notified{{pushWS, push.Event{Kind: push.EventRunCompleted, Path: "/agents/push-run-done", CollapseKey: "run:push-run-done", Detail: "finishes"}}}
	if !reflect.DeepEqual(rec.got, want) {
		t.Fatalf("after a finished run: %+v", rec.got)
	}

	// A redelivery of the same job finds the run already ended: it starts nothing and tells no one.
	if err := run(ctx, done); err != nil {
		t.Fatal(err)
	}
	if len(rec.got) != 1 {
		t.Fatalf("a redelivered job notified again: %+v", rec.got)
	}

	// A run that ends failed without an error for the queue (the intent gate refused it).
	if err := run(ctx, pushRun(t, pool, "push-run-blocked", "blocked")); err != nil {
		t.Fatal(err)
	}
	if len(rec.got) != 2 || rec.got[1].E.Kind != push.EventRunFailed || rec.got[1].E.Path != "/agents/push-run-blocked" {
		t.Fatalf("after a refused run: %+v", rec.got)
	}

	// A handler error is the queue's to judge (retry or give up): nothing yet.
	if err := run(ctx, pushRun(t, pool, "push-run-err", "errors")); err == nil {
		t.Fatal("the handler error was swallowed")
	}
	if len(rec.got) != 2 {
		t.Fatalf("a failed attempt notified before the queue decided: %+v", rec.got)
	}
}

func TestOnlyTheFinalFailureOfARunNotifies(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ctx := context.Background()
	rec := &recordingNotifier{}
	_, hook := wiredRuns(t, pool, rec, func(context.Context, *queue.Claim) error { return nil })

	c := pushRun(t, pool, "push-run-retry", "agencies in Austin")
	setRun(t, pool, "push-run-retry", "running")
	notice := queue.FailureNotice{JobID: 1, JobType: collect.JobTypeCollect, WorkspaceID: pushWS, Payload: c.Payload, Reason: "Heartbeat Timeout"}

	notice.WillRetry = true
	if err := hook(ctx, notice); err != nil {
		t.Fatal(err)
	}
	if len(rec.got) != 0 {
		t.Fatalf("a retry notified: %+v", rec.got)
	}

	// The queue gives up (retries spent, or the stale-claim reaper's last recovery): the ledger hook marks
	// the run failed, then the phone is told.
	notice.WillRetry = false
	if err := hook(ctx, notice); err != nil {
		t.Fatal(err)
	}
	want := []notified{{pushWS, push.Event{Kind: push.EventRunFailed, Path: "/agents/push-run-retry", CollapseKey: "run:push-run-retry", Detail: "agencies in Austin"}}}
	if !reflect.DeepEqual(rec.got, want) {
		t.Fatalf("after the final failure: %+v", rec.got)
	}

	// A cancelled run stays cancelled and silent.
	cc := pushRun(t, pool, "push-run-cancelled", "q")
	setRun(t, pool, "push-run-cancelled", "cancelled")
	notice.Payload = cc.Payload
	if err := hook(ctx, notice); err != nil {
		t.Fatal(err)
	}
	if len(rec.got) != 1 {
		t.Fatalf("a cancelled run notified: %+v", rec.got)
	}
}

func TestRunNotificationsAreNotWiredWithoutANotifier(t *testing.T) {
	called := false
	handlers := map[string]runner{collect.JobTypeCollect: func(context.Context, *queue.Claim) error { called = true; return nil }}
	var none runNotifier
	notifyCollectRuns(nil, none, handlers)
	if err := handlers[collect.JobTypeCollect](context.Background(), &queue.Claim{}); err != nil || !called {
		t.Fatal("the handler was replaced")
	}
}
