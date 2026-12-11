//go:build integration

package outreachinbound_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/outreachstore"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/testpg"
)

func replyMail(msgID, inReplyTo, from, headers, subject, body string) []byte {
	return []byte(strings.ReplaceAll("From: "+from+"\nTo: sales@sender.example\nSubject: "+subject+"\nMessage-ID: "+msgID+
		"\nIn-Reply-To: "+inReplyTo+"\nReferences: "+inReplyTo+"\n"+headers+"\n\n"+body+"\n", "\n", "\r\n"))
}

func sendReplied(t *testing.T, ws string, id int32, pool *pgxpool.Pool) (bool, string) {
	var ok bool
	var st string
	inTx(t, pool, ws, func(ctx context.Context, tx pgx.Tx) {
		if err := tx.QueryRow(ctx, `SELECT replied_at IS NOT NULL, COALESCE(status,'') FROM outreach_sends WHERE id=$1`, id).Scan(&ok, &st); err != nil {
			t.Fatal(err)
		}
	})
	return ok, st
}

func nextSend(t *testing.T, pool *pgxpool.Pool, ws string, enr int) time.Time {
	var at time.Time
	inTx(t, pool, ws, func(ctx context.Context, tx pgx.Tx) {
		if err := tx.QueryRow(ctx, `SELECT next_send_at FROM outreach_enrollments WHERE id=$1`, enr).Scan(&at); err != nil {
			t.Fatal(err)
		}
	})
	return at
}

func TestReplyUnsubscribeStopsAndSuppressesIdempotently(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ws := newWS(t, pool)
	s := seedSend(t, pool, ws, "casey@acme-test.example", "<reply-1@sender.example>", 11)
	other := seedSend(t, pool, ws, "robin@other-test.example", "<reply-1b@sender.example>", 12) // unrelated contact

	raw := replyMail("<in-1@acme-test.example>", "<reply-1@sender.example>", "Casey Roe <casey.roe@acme-test.example>", "",
		"Re: quick question", "Please remove me from your list.\n\nOn Mon, Casey wrote:\n> Hi, want a demo?")
	for i := 0; i < 3; i++ { // the same message, fetched again
		process(t, pool, ws, "20", raw)
	}

	if st, e := enrStatus(t, pool, ws, s.enr); st != "replied" || e != "reply:unsubscribe" {
		t.Fatalf("enrollment %q %q", st, e)
	}
	if ok, st := sendReplied(t, ws, s.sendID, pool); !ok || st != "replied" {
		t.Fatalf("send replied=%v status=%q", ok, st)
	}
	for _, addr := range []string{"casey@acme-test.example", "casey.roe@acme-test.example"} { // the recipient and the replying address
		if r, locked, ok := suppression(t, pool, ws, addr); !ok || r != "unsubscribe" || !locked {
			t.Fatalf("suppression %s: %q locked=%v found=%v", addr, r, locked, ok)
		}
	}
	rows := ledger(t, pool, ws)
	if len(rows) != 1 || rows[0].Kind != "reply_unsubscribe" || rows[0].Matched == nil || *rows[0].Matched != s.sendID {
		t.Fatalf("ledger %+v", rows)
	}
	if st, _ := enrStatus(t, pool, ws, other.enr); st == "replied" {
		t.Fatal("an unrelated contact was stopped")
	}
	if _, _, ok := suppression(t, pool, ws, "robin@other-test.example"); ok {
		t.Fatal("an unrelated contact was suppressed")
	}
	inTx(t, pool, ws, func(ctx context.Context, tx pgx.Tx) {
		if sup, err := outreachstore.IsSuppressed(ctx, tx, ws, "casey@acme-test.example"); err != nil || !sup {
			t.Fatalf("IsSuppressed %v %v", sup, err)
		}
	})
}

func TestReplyInterestedStopsButDoesNotSuppress(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ws := newWS(t, pool)
	s := seedSend(t, pool, ws, "dana@acme-test.example", "<reply-2@sender.example>", 21)
	process(t, pool, ws, "30", replyMail("<in-2@acme-test.example>", "<reply-2@sender.example>", "dana@acme-test.example", "",
		"Re: hello", "Sounds good, let's book a call."))
	if st, e := enrStatus(t, pool, ws, s.enr); st != "replied" || e != "reply:interested" {
		t.Fatalf("enrollment %q %q", st, e)
	}
	if _, _, ok := suppression(t, pool, ws, "dana@acme-test.example"); ok {
		t.Fatal("an interested reply must not suppress")
	}
}

func TestReplyOutOfOfficeKeepsSequenceGoingLater(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ws := newWS(t, pool)
	s := seedSend(t, pool, ws, "eli@acme-test.example", "<reply-3@sender.example>", 31)
	before := nextSend(t, pool, ws, s.enr)
	raw := replyMail("<in-3@acme-test.example>", "<reply-3@sender.example>", "eli@acme-test.example", "Auto-Submitted: auto-replied",
		"Automatic reply: hello", "I am away until next week. To unsubscribe from our newsletter click here.")
	process(t, pool, ws, "40", raw)
	if st, _ := enrStatus(t, pool, ws, s.enr); st != "pending" && st != "scheduled" {
		t.Fatalf("out of office stopped the sequence: %q", st)
	}
	after := nextSend(t, pool, ws, s.enr)
	if d := after.Sub(time.Now()); d < 71*time.Hour || d > 73*time.Hour || !after.After(before) {
		t.Fatalf("next step not deferred ~3 days: %v (before %v)", after, before)
	}
	if ok, _ := sendReplied(t, ws, s.sendID, pool); ok {
		t.Fatal("an auto-reply must not count as a reply")
	}
	if _, _, ok := suppression(t, pool, ws, "eli@acme-test.example"); ok {
		t.Fatal("an auto-reply must not suppress")
	}
	process(t, pool, ws, "40", raw) // again: no further deferral
	if again := nextSend(t, pool, ws, s.enr); !again.Equal(after) {
		t.Fatalf("reprocessing moved the schedule: %v -> %v", after, again)
	}
	if rows := ledger(t, pool, ws); len(rows) != 1 || rows[0].Kind != "reply_out_of_office" {
		t.Fatalf("ledger %+v", rows)
	}
}

func TestReplyToUnknownSendIsNotActedOn(t *testing.T) {
	pool := testpg.NewAppPool(t, 4)
	ws := newWS(t, pool)
	s := seedSend(t, pool, ws, "fran@acme-test.example", "<reply-4@sender.example>", 41)
	process(t, pool, ws, "50", replyMail("<in-4@x.example>", "<someone-elses@elsewhere.example>", "fran@acme-test.example", "", "Re: hi", "Remove me."))
	if st, _ := enrStatus(t, pool, ws, s.enr); st == "replied" {
		t.Fatal("a message that does not cite our send stopped a sequence")
	}
	if _, _, ok := suppression(t, pool, ws, "fran@acme-test.example"); ok {
		t.Fatal("a message that does not cite our send suppressed")
	}
}
