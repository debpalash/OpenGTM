package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/webui"
)

func TestParsePushDevice(t *testing.T) {
	d, errs := parsePushDevice([]byte(`{"platform":"ios","token":"abc123","origin":"https://GTM.example.org/",
		"events":["run.failed","draft.review","run.failed"],"show_details":true}`))
	if len(errs) != 0 {
		t.Fatalf("errors: %+v", errs)
	}
	if d.Platform != "ios" || d.Token != "abc123" || d.Origin != "https://gtm.example.org" || !d.ShowDetails ||
		strings.Join(d.Events, ",") != "run.failed,draft.review" {
		t.Fatalf("device: %+v", d)
	}
	// No events is a valid registration: the device is known but muted.
	if d, errs := parsePushDevice([]byte(`{"platform":"android","token":"t","origin":"http://localhost:3000"}`)); len(errs) != 0 || d.Events == nil || len(d.Events) != 0 {
		t.Fatalf("muted device: %+v %+v", d, errs)
	}

	for name, tc := range map[string]struct{ body, field string }{
		"not json":           {`{`, ""},
		"missing everything": {`{}`, "platform"},
		"unknown platform":   {`{"platform":"web","token":"t","origin":"https://a.example"}`, "platform"},
		"empty token":        {`{"platform":"ios","token":"","origin":"https://a.example"}`, "token"},
		"token with spaces":  {`{"platform":"ios","token":"a b","origin":"https://a.example"}`, "token"},
		"huge token":         {`{"platform":"ios","token":"` + strings.Repeat("a", 4097) + `","origin":"https://a.example"}`, "token"},
		"origin with a path": {`{"platform":"ios","token":"t","origin":"https://a.example/agents"}`, "origin"},
		"origin with a user": {`{"platform":"ios","token":"t","origin":"https://u:p@a.example"}`, "origin"},
		"origin scheme":      {`{"platform":"ios","token":"t","origin":"javascript:alert(1)"}`, "origin"},
		"unknown event":      {`{"platform":"ios","token":"t","origin":"https://a.example","events":["lead.created"]}`, "events"},
	} {
		t.Run(name, func(t *testing.T) {
			_, errs := parsePushDevice([]byte(tc.body))
			if len(errs) == 0 {
				t.Fatal("accepted")
			}
			if tc.field != "" && (len(errs[0].Loc) != 2 || errs[0].Loc[1] != tc.field) {
				t.Fatalf("first error at %v, want %s", errs[0].Loc, tc.field)
			}
			raw, _ := json.Marshal(errs)
			if tc.field == "token" && strings.Contains(string(raw), "aaaa") {
				t.Fatal("validation error echoes the device token")
			}
		})
	}
}

func appLinksGet(t *testing.T, a config.AppLinkSettings, path string) *httptest.ResponseRecorder {
	t.Helper()
	r := httpx.NewRouter()
	RegisterAppLinks(r, Deps{AppLinks: a})
	rec := httptest.NewRecorder()
	r.Handler().ServeHTTP(rec, httptest.NewRequest("GET", path, nil))
	return rec
}

func TestAppLinkFilesAre404UntilConfigured(t *testing.T) {
	for _, p := range []string{"/.well-known/assetlinks.json", "/.well-known/apple-app-site-association"} {
		if rec := appLinksGet(t, config.AppLinkSettings{}, p); rec.Code != http.StatusNotFound {
			t.Errorf("%s unconfigured: %d", p, rec.Code)
		}
		// With the UI embedded these paths must reach the API, or index.html would answer them.
		if !webui.Excluded(p) {
			t.Errorf("%s is not excluded from the embedded UI", p)
		}
	}
}

func TestAppLinkFiles(t *testing.T) {
	fp := strings.TrimSuffix(strings.Repeat("AB:", 32), ":")
	a := config.AppLinkSettings{AndroidPackage: "dev.opengtm.mobile", AndroidFingerprints: []string{fp},
		IOSAppIDs: []string{"TEAM123456.dev.opengtm.mobile"}}

	rec := appLinksGet(t, a, "/.well-known/assetlinks.json")
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("assetlinks: %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	want := `[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"dev.opengtm.mobile","sha256_cert_fingerprints":["` + fp + `"]}}]`
	if got := rec.Body.String(); got != want {
		t.Fatalf("assetlinks body\n got: %s\nwant: %s", got, want)
	}

	rec = appLinksGet(t, a, "/.well-known/apple-app-site-association")
	if rec.Code != 200 || rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("aasa: %d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	want = `{"applinks":{"details":[{"appIDs":["TEAM123456.dev.opengtm.mobile"],"components":[{"/":"/open"},{"/":"/overview"},{"/":"/agents"},{"/":"/agents/*"},{"/":"/outreach"},{"/":"/workbooks/*"},{"/":"/signals"},{"/":"/notifications"}]}]}}`
	if got := rec.Body.String(); got != want {
		t.Fatalf("aasa body\n got: %s\nwant: %s", got, want)
	}

	// One platform configured leaves the other file absent.
	if rec := appLinksGet(t, config.AppLinkSettings{IOSAppIDs: a.IOSAppIDs}, "/.well-known/assetlinks.json"); rec.Code != 404 {
		t.Fatalf("assetlinks without fingerprints: %d", rec.Code)
	}
}

func TestDraftCreatedHook(t *testing.T) {
	if (Deps{}).draftCreated() != nil {
		t.Fatal("a draft hook without push configured")
	}
}
