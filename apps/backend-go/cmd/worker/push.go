package main

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/collect"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/push"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/queue"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

// runNotifier is the part of *push.Notifier the worker uses (tests record the events).
type runNotifier interface {
	Notify(workspaceID string, e push.Event)
}

// workerNotifier builds the phone notifier from PUSH_FCM_* / PUSH_APNS_*: nil when neither is set, an error
// (naming the variable) when one is set wrongly.
func workerNotifier(cfg config.Config, pool *pgxpool.Pool, log *slog.Logger) (*push.Notifier, error) {
	s, err := config.LoadPush()
	if err != nil {
		return nil, err
	}
	n := push.FromSettings(s, pool, egress.NewClientForEnv(cfg.AppEnv, cfg.EgressAllowHosts), log)
	if n != nil {
		log.Info("push notifications enabled", "platforms", s.Platforms())
	}
	return n, nil
}

// collectRun is the ledger row behind a collect job: what the Agents page shows as a run.
type collectRun struct {
	id, status, query string
}

// collectRunOf reads the run a collect queue job belongs to ("" id: none, or unreadable).
func collectRunOf(ctx context.Context, pool *pgxpool.Pool, workspaceID string, payload []byte) collectRun {
	var p struct {
		JobID string `json:"job_id"`
	}
	if json.Unmarshal(payload, &p) != nil || p.JobID == "" || workspaceID == "" {
		return collectRun{}
	}
	run := collectRun{id: p.JobID}
	err := tenancy.InWorkspace(ctx, pool, workspaceID, func(tx pgx.Tx) error {
		row, err := gen.New(tx).CJGet(ctx, p.JobID)
		run.status, run.query = row.Status, row.Query
		return err
	})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Default().Warn("push: run lookup failed", "workspace_id", workspaceID)
		}
		return collectRun{}
	}
	return run
}

func notifyRun(n runNotifier, workspaceID, kind string, run collectRun) {
	n.Notify(workspaceID, push.Event{Kind: kind, Path: "/agents/" + url.PathEscape(run.id),
		CollapseKey: "run:" + run.id, Detail: run.query})
}

// notifyCollectRuns tells subscribed phones when a run on the Agents page (a collect job's ledger row)
// ends. Jobs have no owner, so every subscribed device in the workspace is told, like the in-app
// notifications list. Two places see a run end:
//   - the handler returns nil: the run it started from pending is now done, or failed without a retry;
//   - the queue gives up on the job (handler error, timeout, or the stale-claim reaper): the failure hook
//     that marks the run failed runs first, then this one. A retry is not an ending.
//
// A redelivered job whose run already ended starts nothing and tells no one. Call it after
// collect.RegisterFailureHook (collectHandlers).
func notifyCollectRuns(pool *pgxpool.Pool, n runNotifier, handlers map[string]runner) {
	inner := handlers[collect.JobTypeCollect]
	if n == nil || inner == nil {
		return
	}
	handlers[collect.JobTypeCollect] = func(ctx context.Context, c *queue.Claim) error {
		before := collectRunOf(ctx, pool, c.WorkspaceID, c.Payload)
		err := inner(ctx, c)
		if err != nil || before.status != "pending" {
			return err
		}
		lctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		switch after := collectRunOf(lctx, pool, c.WorkspaceID, c.Payload); after.status {
		case "done":
			notifyRun(n, c.WorkspaceID, push.EventRunCompleted, after)
		case "failed":
			notifyRun(n, c.WorkspaceID, push.EventRunFailed, after)
		}
		return nil
	}
	queue.WrapFailureHook(collect.JobTypeCollect, func(next queue.FailureHook) queue.FailureHook {
		return func(ctx context.Context, fn queue.FailureNotice) error {
			var err error
			if next != nil {
				err = next(ctx, fn)
			}
			if !fn.WillRetry {
				if run := collectRunOf(ctx, pool, fn.WorkspaceID, fn.Payload); run.status == "failed" {
					notifyRun(n, fn.WorkspaceID, push.EventRunFailed, run)
				}
			}
			return err
		}
	})
}
