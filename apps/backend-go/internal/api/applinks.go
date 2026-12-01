package api

import (
	"encoding/json"
	"net/http"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/httpx"
)

// AppLinkPaths are the web routes a phone app may open from an https link to this server (iOS universal
// links; the Android app declares its own in its manifest). /open is the form that names the server in a
// query parameter. Keep in step with the link allow-list in apps/web/src/lib/deep-link.ts and the Android
// list in apps/native/android/app/build.gradle.
var AppLinkPaths = []string{"/open", "/overview", "/agents", "/agents/*", "/outreach", "/workbooks/*", "/signals", "/notifications"}

// RegisterAppLinks serves the two association files that let a phone app built for this server's domain
// open its https links:
//
//	GET /.well-known/assetlinks.json              Android App Links (APP_LINKS_ANDROID_SHA256_FINGERPRINTS)
//	GET /.well-known/apple-app-site-association   iOS universal links (APP_LINKS_IOS_APP_IDS)
//
// Public and unauthenticated, as Google and Apple fetch them. Unconfigured: 404. The routes are always
// registered so the embedded UI's index.html never answers these paths.
func RegisterAppLinks(r *httpx.Router, d Deps) {
	a := d.AppLinks
	if a.AndroidPackage == "" {
		a.AndroidPackage = config.DefaultMobileAppID
	}
	var android, ios []byte
	if len(a.AndroidFingerprints) > 0 {
		android, _ = json.Marshal([]map[string]any{{
			"relation": []string{"delegate_permission/common.handle_all_urls"},
			"target": map[string]any{"namespace": "android_app", "package_name": a.AndroidPackage,
				"sha256_cert_fingerprints": a.AndroidFingerprints},
		}})
	}
	if len(a.IOSAppIDs) > 0 {
		components := make([]map[string]string, 0, len(AppLinkPaths))
		for _, p := range AppLinkPaths {
			components = append(components, map[string]string{"/": p})
		}
		ios, _ = json.Marshal(map[string]any{"applinks": map[string]any{
			"details": []map[string]any{{"appIDs": a.IOSAppIDs, "components": components}}}})
	}
	serve := func(body []byte) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if body == nil {
				httpx.Detail(w, http.StatusNotFound, "Not Found")
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "public, max-age=3600")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(body)
		})
	}
	r.Handle("GET /.well-known/assetlinks.json", serve(android))
	r.Handle("GET /.well-known/apple-app-site-association", serve(ios))
}
