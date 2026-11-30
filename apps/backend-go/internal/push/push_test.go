package push

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
)

func TestLockScreenTextIsGenericUnlessTheDeviceAskedForDetails(t *testing.T) {
	run := Event{Kind: EventRunFailed, Path: "/agents/abc", Detail: "staffing agencies\n in Austin"}
	draft := Event{Kind: EventDraftReview, Path: "/outreach?draft=d1", Detail: "Ann Lee, Acme"}
	for _, tc := range []struct {
		e           Event
		showDetails bool
		want        string
	}{
		{Event{Kind: EventRunCompleted, Detail: "secret query"}, false, "A run finished."},
		{run, false, "A run failed."},
		{draft, false, "A draft is ready for review."},
		{run, true, "Run failed: staffing agencies in Austin"},
		{draft, true, "Draft ready for review: Ann Lee, Acme"},
		{Event{Kind: EventRunCompleted}, true, "A run finished."},
	} {
		m := messageFor(tc.e, "ws-1", Device{Token: "tok", Origin: "https://gtm.example.org", ShowDetails: tc.showDetails})
		if m.Title != "OpenGTM" || m.Body != tc.want {
			t.Errorf("%s details=%v: %q / %q, want body %q", tc.e.Kind, tc.showDetails, m.Title, m.Body, tc.want)
		}
	}
}

func TestDetailIsTruncated(t *testing.T) {
	m := messageFor(Event{Kind: EventRunCompleted, Detail: strings.Repeat("é", 500)}, "ws-1", Device{ShowDetails: true})
	if got := []rune(strings.TrimPrefix(m.Body, "Run finished: ")); len(got) != 80 || got[79] != '…' {
		t.Fatalf("detail length %d: %q", len(got), m.Body)
	}
}

// The data map is what a tap hands to the app: where to go and on which server. Record content never
// travels in it, whatever the device asked for.
func TestDataCarriesOnlyTheRoute(t *testing.T) {
	e := Event{Kind: EventDraftReview, Path: "/outreach?draft=d1", CollapseKey: "draft:d1", Detail: "Ann Lee, Acme"}
	m := messageFor(e, "ws-1", Device{Token: "tok", Origin: "https://gtm.example.org", ShowDetails: true})
	want := map[string]string{"event": "draft.review", "path": "/outreach?draft=d1", "workspace": "ws-1", "server": "https://gtm.example.org"}
	if !reflect.DeepEqual(m.Data, want) || m.CollapseKey != "draft:d1" || m.Token != "tok" {
		t.Fatalf("message: %+v", m)
	}
	if m := messageFor(Event{Kind: EventRunFailed}, "ws-1", Device{}); m.CollapseKey != EventRunFailed {
		t.Fatalf("default collapse key %q", m.CollapseKey)
	}
}

func TestNoProviderMeansNoNotifier(t *testing.T) {
	if n := New(nil, nil, nil); n != nil {
		t.Fatal("a notifier without providers")
	}
	if n := FromSettings(config.PushSettings{}, nil, nil, nil); n != nil {
		t.Fatal("a notifier without settings")
	}
	// Off is a nil notifier, and every call on it is safe.
	var n *Notifier
	n.Notify("ws-1", Event{Kind: EventRunCompleted})
	if sent, err := n.Deliver(context.Background(), "ws-1", Event{Kind: EventRunCompleted}); sent != 0 || err != nil {
		t.Fatalf("Deliver on nil: %d %v", sent, err)
	}
	if n.Supports(PlatformAndroid) || n.Supports(PlatformIOS) {
		t.Fatal("nil notifier supports a platform")
	}
	n.Close(context.Background())
}

type nopProvider struct{}

func (nopProvider) Send(context.Context, Message) error { return nil }

func TestNotifyAfterCloseAndUnknownEventsAreIgnored(t *testing.T) {
	n := New(nil, map[string]Provider{PlatformAndroid: nopProvider{}}, nil)
	if !n.Supports(PlatformAndroid) || n.Supports(PlatformIOS) {
		t.Fatal("Supports")
	}
	n.Notify("ws-1", Event{Kind: "lead.created"}) // not an event anyone can subscribe to
	n.Notify("", Event{Kind: EventRunCompleted})
	n.Close(context.Background())
	n.Close(context.Background())
	n.Notify("ws-1", Event{Kind: EventRunCompleted}) // must not panic on the closed queue
}
