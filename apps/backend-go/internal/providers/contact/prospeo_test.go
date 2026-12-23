package contact

import (
	"io"
	"net/http"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

func TestProspeoVerificationBypassesFinders(t *testing.T) {
	const address = "requested@example.com"
	for _, tc := range []struct {
		name, linkedin, person, response, want string
	}{
		{"linkedin", "https://www.linkedin.com/in/test", "Ada Lovelace", `{"is_valid":true}`, "valid"},
		{"name and domain", "", "Ada Lovelace", `{"is_valid":false}`, "invalid"},
		{"no verdict", "", "", `{}`, "unknown"},
		{"non-boolean verdict", "", "", `{"is_valid":"false"}`, "unknown"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := providers.Input{Field: "email_verify", Lead: map[string]any{
				"email": address, "linkedin_url": tc.linkedin,
				"contact_person": tc.person, "website": "example.com",
			}}
			calls := 0
			client := &http.Client{Transport: ceTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if r.Method != http.MethodPost || r.URL.Path != "/email-verifier" {
					t.Fatalf("verification called %s %s", r.Method, r.URL.Path)
				}
				body, err := io.ReadAll(r.Body)
				if err != nil || string(body) != `{"email":"requested@example.com"}` {
					t.Fatalf("unexpected verification body %s: %v", body, err)
				}
				return ceResponse(http.StatusOK, `{"response":`+tc.response+`}`), nil
			})}
			out, err := (prospeo{}).Enrich(t.Context(), client, keyOf(testKey), in)
			if err != nil || out.Error != "" || calls != 1 || out.Value != tc.want {
				t.Fatalf("calls=%d output=%+v error=%v, want %s", calls, out, err, tc.want)
			}
			if got, _ := out.Extra.Get("email"); got != address {
				t.Fatalf("verified %v, want %s", got, address)
			}
		})
	}
}

func TestProspeoVerificationRequiresAnAddress(t *testing.T) {
	in := providers.Input{Field: "email_verify", Lead: map[string]any{
		"website": "example.com", "contact_person": "Ada Lovelace",
	}}
	client := &http.Client{Transport: ceTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("verification without an address must not start a lookup")
		return nil, nil
	})}
	out, err := (prospeo{}).Enrich(t.Context(), client, keyOf(testKey), in)
	if err != nil || out.Error == "" {
		t.Fatalf("output=%+v error=%v", out, err)
	}
}

func TestProspeoEmailDiscoveryStillUsesFinder(t *testing.T) {
	in := providers.Input{Field: "email", Lead: map[string]any{
		"email": "existing@example.com", "linkedin_url": "https://www.linkedin.com/in/test",
	}}
	client := &http.Client{Transport: ceTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/linkedin-email-finder" {
			t.Fatalf("unexpected discovery endpoint %s", r.URL.Path)
		}
		return ceResponse(http.StatusOK, `{"response":{"email":"found@example.com"}}`), nil
	})}
	out, err := (prospeo{}).Enrich(t.Context(), client, keyOf(testKey), in)
	if err != nil || out.Value != "found@example.com" {
		t.Fatalf("output=%+v error=%v", out, err)
	}
}
