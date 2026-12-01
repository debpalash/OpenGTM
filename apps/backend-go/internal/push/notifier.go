package push

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/tenancy"
)

const (
	queueSize = 256
	// deliverTimeout bounds one event: the device lookup and every send for it.
	deliverTimeout = 20 * time.Second
)

type queued struct {
	workspaceID string
	event       Event
}

// Notifier turns workspace events into notifications for the devices subscribed to them. A nil *Notifier is
// the feature turned off: every method is a no-op.
type Notifier struct {
	pool      *pgxpool.Pool
	providers map[string]Provider
	log       *slog.Logger

	mu     sync.RWMutex
	closed bool
	queue  chan queued
	done   chan struct{}
}

// New starts a notifier that sends through providers (keyed by platform). No providers: nil.
func New(pool *pgxpool.Pool, providers map[string]Provider, log *slog.Logger) *Notifier {
	if len(providers) == 0 {
		return nil
	}
	if log == nil {
		log = slog.Default()
	}
	n := &Notifier{pool: pool, providers: providers, log: log, queue: make(chan queued, queueSize), done: make(chan struct{})}
	go n.run()
	return n
}

// FromSettings builds the notifier for the configured providers; nil when none is. client must be able to
// reach fcm.googleapis.com, the service account's token_uri and api.push.apple.com (HTTP/2).
func FromSettings(s config.PushSettings, pool *pgxpool.Pool, client *http.Client, log *slog.Logger) *Notifier {
	providers := map[string]Provider{}
	if f := s.FCM; f != nil {
		providers[PlatformAndroid] = &FCM{ProjectID: f.ProjectID, ClientEmail: f.ClientEmail, TokenURI: f.TokenURI, Key: f.Key, HTTP: client}
	}
	if a := s.APNs; a != nil {
		base := APNsProduction
		if a.Sandbox {
			base = APNsSandbox
		}
		providers[PlatformIOS] = &APNs{KeyID: a.KeyID, TeamID: a.TeamID, Topic: a.Topic, Key: a.Key, BaseURL: base, HTTP: client}
	}
	return New(pool, providers, log)
}

// Supports reports whether devices of platform can be notified.
func (n *Notifier) Supports(platform string) bool {
	if n == nil {
		return false
	}
	_, ok := n.providers[platform]
	return ok
}

// Notify queues e for the workspace's subscribed devices and returns at once. When the queue is full the
// event is dropped: a late notification is worth less than a stalled worker.
func (n *Notifier) Notify(workspaceID string, e Event) {
	if n == nil || workspaceID == "" || !KnownEvent(e.Kind) {
		return
	}
	n.mu.RLock()
	defer n.mu.RUnlock()
	if n.closed {
		return
	}
	select {
	case n.queue <- queued{workspaceID, e}:
	default:
		n.log.Warn("push: queue full, notification dropped", "event", e.Kind, "workspace_id", workspaceID)
	}
}

func (n *Notifier) run() {
	for q := range n.queue {
		ctx, cancel := context.WithTimeout(context.Background(), deliverTimeout)
		if _, err := n.Deliver(ctx, q.workspaceID, q.event); err != nil {
			n.log.Warn("push: delivery failed", "event", q.event.Kind, "workspace_id", q.workspaceID, "err", err)
		}
		cancel()
	}
	close(n.done)
}

// Close stops accepting events and waits for the queued ones until ctx ends.
func (n *Notifier) Close(ctx context.Context) {
	if n == nil {
		return
	}
	n.mu.Lock()
	if !n.closed {
		n.closed = true
		close(n.queue)
	}
	n.mu.Unlock()
	select {
	case <-n.done:
	case <-ctx.Done():
	}
}

// Deliver sends e to every device in the workspace subscribed to it and returns how many sends succeeded.
// Devices whose token the provider no longer knows are deleted. A send error is logged (never the token)
// and does not stop the others; the returned error is a database failure.
func (n *Notifier) Deliver(ctx context.Context, workspaceID string, e Event) (sent int, err error) {
	if n == nil {
		return 0, nil
	}
	var devices []Device
	if err := tenancy.InWorkspace(ctx, n.pool, workspaceID, func(tx pgx.Tx) (err error) {
		devices, err = Subscribed(ctx, tx, workspaceID, e.Kind)
		return err
	}); err != nil {
		return 0, err
	}
	var dead []string
	for _, d := range devices {
		p := n.providers[d.Platform]
		if p == nil {
			continue // registered while that provider was configured
		}
		switch err := p.Send(ctx, messageFor(e, workspaceID, d)); {
		case err == nil:
			sent++
		case errors.Is(err, ErrUnregistered):
			dead = append(dead, d.ID)
		default:
			n.log.Warn("push: send failed", "event", e.Kind, "workspace_id", workspaceID, "platform", d.Platform, "device_id", d.ID, "err", err)
		}
	}
	if len(dead) == 0 {
		return sent, nil
	}
	// The sends may have used up ctx; the cleanup still has to happen.
	cctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	return sent, tenancy.InWorkspace(cctx, n.pool, workspaceID, func(tx pgx.Tx) error {
		_, err := tx.Exec(cctx, `DELETE FROM push_devices WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, workspaceID, dead)
		return err
	})
}
