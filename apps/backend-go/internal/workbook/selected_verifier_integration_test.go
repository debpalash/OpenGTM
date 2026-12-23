//go:build integration

package workbook_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
	_ "github.com/debpalash/OpenGTM/apps/backend-go/internal/providers/scrape" // register the free native MailScout verifier
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/workbook"
)

const selectedVerifierManifest = `{"name":"check","capability":"email_verify","default_confidence":0.8,"auth":{"type":"none"},
  "request":{"method":"POST","url":"http://sim.provider.example/check","timeout":5,"query":{"email":"{{input.email}}"}},
  "response":{"mappings":{"email_verify":"$.v"}}}`

func TestEmailVerifyColumnUsesExplicitlySelectedProvider(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-verifier", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, r *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		if got := r.URL.Query().Get("email"); got != "person@example.com" {
			t.Errorf("selected verifier received %q, want row email", got)
		}
		fmt.Fprint(w, `{"v":"invalid"}`)
	})
	fallback := &verifyLog{}
	deps := emailDeps(e, s, fallback.fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-verifier", map[string]float64{"pe": 0, "check": 0.05}, nil))
	if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 1 {
		t.Fatalf("selected verifier calls = %d, want 1", s.count("check"))
	}
	if got := e.str(wsA, `SELECT value FROM workbook_enrichments WHERE column_id='c_ver'`); got != "invalid" {
		t.Fatalf("selected verifier verdict = %q, want invalid", got)
	}
	if len(fallback.emails) != 0 {
		t.Fatalf("unselected fallback verifier was called: %v", fallback.emails)
	}
	if got := e.str(wsA, `SELECT coalesce(cell_metadata->'verify'->>'email', '') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "person@example.com" {
		t.Fatalf("verification evidence email = %q, want row email", got)
	}
}

func TestSelectedVerifierInvalidatesVerdictWhenAddressIsRemoved(t *testing.T) {
	e := setup(t, wsA)
	const selected = `[{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","waterfall":["check"]}]`
	e.seedRows(wsA, "wb-selected-removed", selected, `{"email":"person@example.com"}`)
	s := newSim(t, func(_ string, _ int, w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"v":"valid"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"check": selectedVerifierManifest}}
	first := e.claim(wsA, payloadFor(wsA, "wb-selected-removed", map[string]float64{"check": 0.05}, nil))
	if _, err := workbook.Run(e.ctx, deps, first); err != nil {
		t.Fatal(err)
	}
	if tag, err := e.pool.Exec(e.ctx, `UPDATE jobs SET status='pending', worker_id=NULL, locked_at=NULL, completed_at=NULL, started_at=NULL, next_run_at=NULL WHERE id=$1`, first.ID); err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("requeue: %v %v", tag, err)
	}
	e.inWS(wsA, func(tx pgx.Tx) error {
		_, err := tx.Exec(e.ctx, `UPDATE workbook_rows SET data='{}'::json WHERE workbook_id='wb-selected-removed'`)
		return err
	})
	if _, err := workbook.Run(e.ctx, deps, e.reclaim()); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 1 {
		t.Fatalf("verifier calls = %d, want 1", s.count("check"))
	}
	if got := e.str(wsA, `SELECT coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "" {
		t.Fatalf("old verification must not be displayed after the address is removed, got %q", got)
	}
}

func TestSelectedVerifierUnknownContinuesToNextSelectedProvider(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check","second"]}`
	e.seed(wsA, "wb-selected-chain", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		switch name {
		case "pe":
			fmt.Fprint(w, `{"v":"person@example.com"}`)
		case "check":
			fmt.Fprint(w, `{"v":"unknown"}`)
		default:
			fmt.Fprint(w, `{"v":"invalid"}`)
		}
	})
	fallback := &verifyLog{}
	deps := emailDeps(e, s, fallback.fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{
		"pe": emailManifest, "check": selectedVerifierManifest,
		"second": strings.ReplaceAll(selectedVerifierManifest, "check", "second"),
	}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-chain", map[string]float64{"pe": 0, "check": 0.05, "second": 0.05}, nil))
	if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 1 || s.count("second") != 1 {
		t.Fatalf("calls: first=%d second=%d, want one each", s.count("check"), s.count("second"))
	}
	if got := e.str(wsA, `SELECT value FROM workbook_enrichments WHERE column_id='c_ver'`); got != "invalid" {
		t.Fatalf("verdict = %q, want invalid", got)
	}
	if len(fallback.emails) != 0 {
		t.Fatalf("unselected fallback verifier was called: %v", fallback.emails)
	}
}

func TestSelectedVerifierUnknownDoesNotBecomeAFilledVerdict(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-unknown", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		fmt.Fprint(w, `{"v":"unknown"}`)
	})
	fallback := &verifyLog{}
	deps := emailDeps(e, s, fallback.fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-unknown", map[string]float64{"pe": 0, "check": 0.05}, nil))
	result, err := workbook.Run(e.ctx, deps, claim)
	if err != nil {
		t.Fatal(err)
	}
	if result.Completed != 1 || result.NoData != 1 {
		t.Fatalf("result %+v, want one filled email and one inconclusive verification", result)
	}
	if got := e.str(wsA, `SELECT coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "" {
		t.Fatalf("unknown verdict must not fill the cell, got %q", got)
	}
	if got := e.str(wsA, `SELECT coalesce(cell_metadata->'verify'->>'status','') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "unknown" {
		t.Fatalf("verification evidence status = %q, want unknown", got)
	}
	if len(fallback.emails) != 0 {
		t.Fatalf("unselected fallback verifier was called: %v", fallback.emails)
	}
}

func TestEmptySelectedVerifierChainDoesNotUseFallback(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":[]}`
	e.seed(wsA, "wb-selected-empty", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(_ string, _ int, w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"v":"person@example.com"}`)
	})
	fallback := &verifyLog{}
	claim := e.claim(wsA, emailPayload("wb-selected-empty"))
	if _, err := workbook.Run(e.ctx, emailDeps(e, s, fallback.fn("valid")), claim); err != nil {
		t.Fatal(err)
	}
	if len(fallback.emails) != 0 {
		t.Fatalf("empty selection called the fallback verifier: %v", fallback.emails)
	}
	if got := e.str(wsA, `SELECT coalesce(error,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "no_providers_selected" {
		t.Fatalf("error = %q, want no_providers_selected", got)
	}
}

func TestSelectedPaidVerifierUsesSpendLedger(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-paid", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		fmt.Fprint(w, `{"v":"valid"}`)
	})
	fallback := &verifyLog{}
	deps := emailDeps(e, s, fallback.fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-paid", map[string]float64{"pe": 0, "check": 0.05}, nil))
	if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 1 {
		t.Fatalf("selected verifier calls = %d, want 1", s.count("check"))
	}
	if got := e.str(wsA, `SELECT provider || ':' || status || ':' || settled_microusd FROM workbook_spend_attempts WHERE workbook_id='wb-selected-paid'`); got != "check:settled:50000" {
		t.Fatalf("spend attempt = %q, want check:settled:50000", got)
	}
}

func TestSelectedVerifierWithUnknownPriceDoesNotCallProvider(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-unpriced", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(_ string, _ int, w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, `{"v":"person@example.com"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	var payload map[string]any
	if err := json.Unmarshal(payloadFor(wsA, "wb-selected-unpriced", map[string]float64{"pe": 0, "check": 0}, nil), &payload); err != nil {
		t.Fatal(err)
	}
	delete(payload["go"].(map[string]any)["costs"].(map[string]any), "check")
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := workbook.Run(e.ctx, deps, e.claim(wsA, raw)); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 0 {
		t.Fatalf("unpriced verifier made %d calls", s.count("check"))
	}
	if got := e.str(wsA, `SELECT coalesce(error,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "provider_price_unknown" {
		t.Fatalf("error = %q, want provider_price_unknown", got)
	}
}

func TestSelectedVerifierDoesNotReuseVerdictForChangedAddress(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-changed", "["+emailCol+","+selected+"]", 1, 10)
	email := "first@example.com"
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprintf(w, `{"v":%q}`, email)
			return
		}
		fmt.Fprint(w, `{"v":"valid"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	payload := payloadFor(wsA, "wb-selected-changed", map[string]float64{"pe": 0, "check": 0.05}, nil)
	first := e.claim(wsA, payload)
	if _, err := workbook.Run(e.ctx, deps, first); err != nil {
		t.Fatal(err)
	}
	if got := e.str(wsA, `SELECT value FROM workbook_enrichments WHERE column_id='c_ver'`); got != "valid" {
		t.Fatalf("first verdict = %q", got)
	}
	if tag, err := e.pool.Exec(e.ctx, `UPDATE jobs SET status='pending', worker_id=NULL, locked_at=NULL, completed_at=NULL, started_at=NULL, next_run_at=NULL WHERE id=$1`, first.ID); err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("requeue: %v %v", tag, err)
	}
	email = "second@example.com"
	if _, err := workbook.Run(e.ctx, deps, e.reclaim()); err != nil {
		t.Fatal(err)
	}
	if s.count("check") != 1 {
		t.Fatalf("paid verifier calls = %d, want 1", s.count("check"))
	}
	if got := e.str(wsA, `SELECT coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "" {
		t.Fatalf("old verification must not be displayed for a changed address, got %q", got)
	}
}

func TestSelectedVerifierKeepsVerdictWhenSameAddressRetryIsInconclusive(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-same", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, n int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		if n == 1 {
			fmt.Fprint(w, `{"v":"valid"}`)
			return
		}
		fmt.Fprint(w, `{"v":"unknown"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	payload := payloadFor(wsA, "wb-selected-same", map[string]float64{"pe": 0, "check": 0.05}, nil)
	first := e.claim(wsA, payload)
	if _, err := workbook.Run(e.ctx, deps, first); err != nil {
		t.Fatal(err)
	}
	if _, err := workbook.Run(e.ctx, deps, e.claim(wsA, payload)); err != nil {
		t.Fatal(err)
	}
	if got := e.str(wsA, `SELECT value FROM workbook_enrichments WHERE column_id='c_ver'`); got != "valid" {
		t.Fatalf("prior verdict for unchanged email = %q, want valid", got)
	}
	if s.count("check") != 2 {
		t.Fatalf("verifier calls = %d, want 2", s.count("check"))
	}
}

func TestSelectedVerifierWithUnknownCatalogPriceDoesNotCallProvider(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["neverbounce_verify"]}`
	e.seed(wsA, "wb-selected-unknown-price", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		fmt.Fprint(w, `{"v":"valid"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "neverbounce_verify": strings.ReplaceAll(selectedVerifierManifest, "check", "neverbounce_verify")}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-unknown-price", map[string]float64{"pe": 0, "neverbounce_verify": 0}, nil))
	if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
		t.Fatal(err)
	}
	if s.count("neverbounce_verify") != 0 {
		t.Fatalf("unpriced verifier made %d calls", s.count("neverbounce_verify"))
	}
	if got := e.str(wsA, `SELECT coalesce(error,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "provider_price_unknown" {
		t.Fatalf("error = %q, want provider_price_unknown", got)
	}
}

func TestSelectedVerifierWithConfiguredPriceUsesSpendLedger(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["neverbounce_verify"]}`
	e.seed(wsA, "wb-selected-priced", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		fmt.Fprint(w, `{"v":"valid"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "neverbounce_verify": strings.ReplaceAll(selectedVerifierManifest, "check", "neverbounce_verify")}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-priced", map[string]float64{"pe": 0, "neverbounce_verify": 0.05}, nil))
	if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
		t.Fatal(err)
	}
	if s.count("neverbounce_verify") != 1 {
		t.Fatalf("priced verifier calls = %d, want 1", s.count("neverbounce_verify"))
	}
	if got := e.str(wsA, `SELECT provider || ':' || status || ':' || settled_microusd FROM workbook_spend_attempts WHERE workbook_id='wb-selected-priced'`); got != "neverbounce_verify:settled:50000" {
		t.Fatalf("spend attempt = %q", got)
	}
}

func TestSelectedVerifierUnrecognizedVerdictIsInconclusive(t *testing.T) {
	e := setup(t, wsA)
	const selected = `{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","input_columns":["c_email"],"waterfall":["check"]}`
	e.seed(wsA, "wb-selected-unrecognized", "["+emailCol+","+selected+"]", 1, 10)
	s := newSim(t, func(name string, _ int, w http.ResponseWriter, _ *http.Request) {
		if name == "pe" {
			fmt.Fprint(w, `{"v":"person@example.com"}`)
			return
		}
		fmt.Fprint(w, `{"v":"unexpected_vendor_status"}`)
	})
	deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
	deps.Manifests = manifestSrv{body: map[string]string{"pe": emailManifest, "check": selectedVerifierManifest}}
	claim := e.claim(wsA, payloadFor(wsA, "wb-selected-unrecognized", map[string]float64{"pe": 0, "check": 0.05}, nil))
	result, err := workbook.Run(e.ctx, deps, claim)
	if err != nil {
		t.Fatal(err)
	}
	if result.Completed != 1 || result.NoData != 1 {
		t.Fatalf("result %+v, want one email and one inconclusive verification", result)
	}
	if got := e.str(wsA, `SELECT coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "" {
		t.Fatalf("unrecognized verdict must not fill the cell, got %q", got)
	}
}

func TestSelectedNativeVerifierResponses(t *testing.T) {
	for _, tc := range []struct{ name, confidence, email, want string }{
		{"abstract_api", "smtp_verified", "", "valid"},
		{"abstract_api", "verified", "", "risky"},
		{"abstract_api", "pattern", "", ""},
		{"mailscout", "smtp_verified", "person@example.com", "valid"},
		{"mailscout", "pattern", "person@example.com", "catch_all"},
		{"mailscout", "smtp_verified", "other@example.com", ""},
	} {
		t.Run(tc.name+"_"+tc.confidence+"_"+tc.email, func(t *testing.T) {
			e := setup(t, wsA)
			selected := fmt.Sprintf(`[{"id":"c_ver","type":"waterfall","name":"Email Verify","target_field":"email_verify","waterfall":[%q]}]`, tc.name)
			e.seedRows(wsA, "wb-native-verify", selected, `{"email":"person@example.com"}`)
			s := newSim(t, func(_ string, _ int, w http.ResponseWriter, _ *http.Request) {
				fmt.Fprintf(w, `{"confidence":%q,"email":%q}`, tc.confidence, tc.email)
			})
			body := fmt.Sprintf(`{"name":%q,"capability":"email_verify","default_confidence":0.8,"auth":{"type":"none"},"request":{"method":"POST","url":"http://sim.provider.example/%s","timeout":5},"response":{"mappings":{"email_confidence":"$.confidence","email":"$.email"}}}`, tc.name, tc.name)
			deps := emailDeps(e, s, (&verifyLog{}).fn("valid"))
			deps.Manifests = manifestSrv{body: map[string]string{tc.name: body}}
			claim := e.claim(wsA, payloadFor(wsA, "wb-native-verify", map[string]float64{tc.name: 0.05}, nil))
			if _, err := workbook.Run(e.ctx, deps, claim); err != nil {
				t.Fatal(err)
			}
			if got := e.str(wsA, `SELECT coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != tc.want {
				t.Fatalf("verdict = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSelectedVerifierSynchronousPricing(t *testing.T) {
	for _, tc := range []struct {
		mode, provider string
		wantCalls      int
		wantResult     string
	}{
		{"cell", "neverbounce_verify", 0, "provider_price_unknown"},
		{"rows", "neverbounce_verify", 0, "provider_price_unknown"},
		{"cell", "mailscout", 1, "valid"},
		{"rows", "mailscout", 1, "valid"},
	} {
		t.Run(tc.mode+"/"+tc.provider, func(t *testing.T) {
			e := setup(t, wsA)
			const wb = "wb-sync-verify"
			cols := fmt.Sprintf(`[{"id":"c_ver","type":"waterfall","target_field":"email_verify","waterfall":[%q]}]`, tc.provider)
			e.seedRows(wsA, wb, cols, `{"email":"person@example.com"}`)
			row := e.one(wsA, `SELECT id FROM workbook_rows WHERE workbook_id=$1`, wb)
			d := e.deps(newSim(t, nil), nil)
			runner := &fakeRunner{fn: func(context.Context, string, providers.Input) (providers.Output, error) {
				return providers.Output{Extra: obj("email_verify", "valid")}, nil
			}}
			d.Runner = runner
			var err error
			if tc.mode == "cell" {
				_, err = workbook.EnrichCell(e.ctx, d, workbook.CellRequest{WorkspaceID: wsA, WorkbookID: wb, RowID: row, ColumnID: "c_ver"})
			} else {
				_, err = workbook.RunRows(e.ctx, d, wsA, wb, []string{"c_ver"}, []int32{int32(row)}, 0)
			}
			if err != nil {
				t.Fatal(err)
			}
			if n := runner.callCount(); n != tc.wantCalls {
				t.Fatalf("verifier calls = %d, want %d", n, tc.wantCalls)
			}
			if got := e.str(wsA, `SELECT coalesce(value,error) FROM workbook_enrichments WHERE column_id='c_ver'`); got != tc.wantResult {
				t.Fatalf("verifier result = %q, want %q", got, tc.wantResult)
			}
		})
	}
}

func TestSelectedVerifierLegacyRetryChecksStoredAddress(t *testing.T) {
	e := setup(t, wsA)
	const wb = "wb-legacy-verify"
	const cols = `[{"id":"c_ver","type":"waterfall","target_field":"email_verify","waterfall":["abstract_api"]}]`
	e.seed(wsA, wb, cols, 0, 10)
	var leadID int64
	e.inWS(wsA, func(tx pgx.Tx) error {
		if _, err := tx.Exec(e.ctx, `UPDATE workbooks SET source_type='leads_filter' WHERE id=$1`, wb); err != nil {
			return err
		}
		return tx.QueryRow(e.ctx, `INSERT INTO leads (workspace_id,company,website,email)
		    VALUES ($1,'Legacy Verify','legacy-verify.example.com','person@example.com') RETURNING id`, wsA).Scan(&leadID)
	})
	d := e.deps(newSim(t, nil), nil)
	verdict := "valid"
	d.Runner = &fakeRunner{fn: func(context.Context, string, providers.Input) (providers.Output, error) {
		return providers.Output{Extra: obj("email_verify", verdict)}, nil
	}}
	req := workbook.CellRequest{WorkspaceID: wsA, WorkbookID: wb, RowID: leadID, ColumnID: "c_ver", Force: true}
	run := func() {
		t.Helper()
		if _, err := workbook.EnrichCell(e.ctx, d, req); err != nil {
			t.Fatal(err)
		}
	}
	run()
	verdict = "unknown"
	run()
	if got := e.str(wsA, `SELECT status || ':' || coalesce(value,'') || ':' || coalesce(cell_metadata->'last_failed_attempt'->>'status','')
	    FROM workbook_enrichments WHERE column_id='c_ver'`); got != "complete:valid:error" {
		t.Fatalf("unchanged address = %q, want previous verdict and failed attempt", got)
	}
	e.inWS(wsA, func(tx pgx.Tx) error {
		_, err := tx.Exec(e.ctx, `UPDATE leads SET email='other@example.com' WHERE id=$1`, leadID)
		return err
	})
	run()
	if got := e.str(wsA, `SELECT status || ':' || coalesce(value,'') FROM workbook_enrichments WHERE column_id='c_ver'`); got != "error:" {
		t.Fatalf("changed address = %q, want error without a stale verdict", got)
	}
}

func TestSelectedMailScoutInconclusive(t *testing.T) {
	for _, tc := range []struct {
		name, firstError, next, want string
		retries, calls               int
	}{
		{"no retry for no data", "smtp_unverified", "", "email_inconclusive", 1, 1},
		{"retry a real error", "SMTP connection failed", "", "provider_error", 1, 2},
		{"try next verifier", "smtp_unverified", "valid", "valid", 0, 2},
		{"retain paid verifier failure", "smtp_unverified", "error", "accounting_uncertain", 0, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := setup(t, wsA)
			const wb = "wb-inconclusive-smtp"
			chain := []string{"mailscout"}
			if tc.next != "" {
				chain = append(chain, "abstract_api")
			}
			order, _ := json.Marshal(chain)
			cols := fmt.Sprintf(`[{"id":"c_ver","type":"waterfall","target_field":"email_verify","waterfall":%s}]`, order)
			e.seedRows(wsA, wb, cols, `{"email":"person@example.com"}`)
			d := e.deps(newSim(t, nil), nil)
			runner := &fakeRunner{fn: func(_ context.Context, name string, _ providers.Input) (providers.Output, error) {
				if name == "mailscout" {
					return providers.Output{Error: tc.firstError}, nil
				}
				if tc.next == "error" {
					return providers.Output{Error: "AbstractAPI error: 500"}, nil
				}
				return providers.Output{Extra: obj("email_confidence", "smtp_verified")}, nil
			}}
			d.Runner = runner
			claim := e.claim(wsA, payloadNoManifests(wsA, wb, nil, map[string]any{"retry_passes": tc.retries}))
			res, err := workbook.Run(e.ctx, d, claim)
			if err != nil {
				t.Fatal(err)
			}
			if n := runner.callCount(); n != tc.calls {
				t.Errorf("verifier calls = %d, want %d", n, tc.calls)
			}
			if got := e.str(wsA, `SELECT coalesce(value,split_part(error,':',1)) FROM workbook_enrichments WHERE column_id='c_ver'`); got != tc.want {
				t.Errorf("verification result = %q, want %q", got, tc.want)
			}
			if tc.want == "email_inconclusive" {
				if res.NoData != 1 || res.Errors != 0 || res.Completed != 0 {
					t.Errorf("result %+v, want one no-data cell", res)
				}
				if got := e.str(wsA, `SELECT cell_metadata->'verify'->>'source' FROM workbook_enrichments WHERE column_id='c_ver'`); got != "mailscout" {
					t.Errorf("inconclusive verifier = %q, want mailscout", got)
				}
			}
		})
	}
}
