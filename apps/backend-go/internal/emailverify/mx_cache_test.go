package emailverify

import (
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"
)

func TestNullMXIsNotMissingDNS(t *testing.T) {
	for _, tc := range []struct{ records, want string }{
		{`[[0,"."]]`, StatusInvalid},
		{`[[10,"."]]`, StatusUnknown},
		{`[[0,"."],[10,"mail.example.com."]]`, StatusUnknown},
		{`[]`, StatusUnknown},
		{`"SERVFAIL"`, StatusUnknown},
	} {
		t.Run(tc.records, func(t *testing.T) {
			w := newWorld(map[string]json.RawMessage{"example.com": json.RawMessage(tc.records)}, nil)
			d := NewDeps()
			d.Resolver = w
			d.NewSession = func() SMTPSession { t.Fatal("unexpected SMTP connection"); return nil }
			ctx := t.Context()
			const address = "sample@example.com"
			if HasMX(ctx, d, "example.com") {
				t.Fatal("unusable MX treated as a mail host")
			}
			v, err := Cascade(ctx, d, "", address)
			if err != nil || v.Status != tc.want || len(w.log) != 1 {
				t.Fatalf("cached lookup: %+v %v", v, err)
			}
			if tc.want == StatusInvalid {
				if v.Detail != "null_mx" {
					t.Fatalf("wrong reason: %s", v.Detail)
				}
				single, err := VerifyEmail(ctx, d, address)
				if err != nil || single.Email != "" || single.Deliverable == nil || *single.Deliverable {
					t.Fatalf("address from a no-mail domain retained: %+v %v", single, err)
				}
				best, err := PickBestEmail(ctx, d, []string{address, "other@example.com"})
				if err != nil || best.Email != "" || best.Deliverable == nil || *best.Deliverable {
					t.Fatalf("a pattern survived a no-mail domain: %+v %v", best, err)
				}
			}
		})
	}
}

// DNS only: NewDeps has no dialer or provider credentials. Never test a real mailbox.
func TestLiveMailDomainControls(t *testing.T) {
	if os.Getenv("OPENGTM_LIVE_MAIL_DNS") != "1" {
		t.Skip("set OPENGTM_LIVE_MAIL_DNS=1 for public DNS controls")
	}
	d := NewDeps()
	for _, domain := range []string{"example.com", "example.org", "example.net"} {
		t.Run(domain, func(t *testing.T) {
			v, err := Cascade(t.Context(), d, "", "sample@"+domain)
			if err != nil || v.Status != StatusInvalid || v.Detail != "null_mx" {
				t.Fatalf("expected explicit null MX, got %s (%s) %v", v.Status, v.Detail, err)
			}
		})
	}
	if !HasMX(t.Context(), d, "microsoft.com") {
		t.Fatal("positive control: no usable MX for microsoft.com")
	}
}

func TestResolveMXNegativeCacheRecovery(t *testing.T) {
	for _, response := range []string{`"SERVFAIL"`, `[]`} {
		t.Run(response, func(t *testing.T) {
			now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
			w := newWorld(map[string]json.RawMessage{"example.com": json.RawMessage(response)}, nil)
			d := NewDeps()
			d.Resolver, d.Now = w, func() time.Time { return now }
			if got := ResolveMX(context.Background(), d, "example.com"); got != "" {
				t.Fatalf("failed lookup = %q", got)
			}
			w.mx["example.com"] = json.RawMessage(`[[10,"mx.example.com."]]`)
			now = now.Add(30 * time.Second)
			if got := ResolveMX(context.Background(), d, "example.com"); got != "" || len(w.log) != 1 {
				t.Fatalf("negative cache not reused: host %q lookups %d", got, len(w.log))
			}
			now = now.Add(30 * time.Second)
			if got := ResolveMX(context.Background(), d, "example.com"); got != "mx.example.com" {
				t.Fatalf("DNS recovered but cached failure persisted: %q", got)
			}
			now = now.Add(2 * time.Minute)
			w.mx["example.com"] = json.RawMessage(`"SERVFAIL"`)
			if got := ResolveMX(context.Background(), d, "example.com"); got != "mx.example.com" || len(w.log) != 2 {
				t.Fatalf("positive cache expired early: host %q lookups %d", got, len(w.log))
			}
		})
	}
}

func TestResolveMXCancelledCallerDoesNotCache(t *testing.T) {
	w := newWorld(map[string]json.RawMessage{"example.com": json.RawMessage(`"SERVFAIL"`)}, nil)
	d := NewDeps()
	d.Resolver = w
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := ResolveMX(ctx, d, "example.com"); got != "" {
		t.Fatalf("cancelled lookup = %q", got)
	}
	w.mx["example.com"] = json.RawMessage(`[[10,"mx.example.com."]]`)
	if got := ResolveMX(context.Background(), d, "example.com"); got != "mx.example.com" {
		t.Fatalf("cancelled caller poisoned cache: %q", got)
	}
}
