package main

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"fmt"
	"strings"
	"sync"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/browserclient"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/config"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/leadweb"
)

// sharedWeb is the worker's one leadweb: the search cache (salted per workspace), per-domain rate
// limiter, circuit breaker and proxy accounting are process-wide, so collect, the in-process
// providers (rpclocal), AI columns and source workbooks hitting the same site or engine share one
// budget instead of each getting the full rate (review 3a L9).
type sharedWeb struct {
	Web     *leadweb.Web
	Browser *browserclient.Client
}

var (
	// Only this worker needs to compare cache entries across requests.
	sharedWebKey = func() (key [32]byte) {
		rand.Read(key[:])
		return key
	}()
	sharedWebMu sync.Mutex
	sharedWebs  = map[[32]byte]sharedWeb{}
)

// workerLeadweb returns the process's leadweb for the browser-service and leadweb settings get
// resolves, building it on first use. The Browser client is unconfigured (its calls fail with
// browserclient.ErrUnavailable) when BROWSER_SERVICE_URL / _TOKEN are unset.
func workerLeadweb(cfg config.Config, get func(string) string) (sharedWeb, error) {
	if get == nil {
		get = config.Getenv
	}
	sc := config.ScrapeFrom(get)
	lw, err := config.LeadwebFrom(get)
	if err != nil {
		return sharedWeb{}, err
	}
	// Secret formatting is deliberately redacted. Fingerprint the actual
	// credentials separately so different provider accounts never share a cache.
	credentials := hmac.New(sha256.New, sharedWebKey[:])
	for _, secret := range []config.Secret{sc.BrowserToken, lw.SerpAPIKey, lw.BingKey, lw.GoogleCSEID, lw.GoogleCSEKey,
		lw.BraveKey, lw.SerpingAPIKey, lw.SerplyKey, lw.FirecrawlKey, lw.MonidKey, lw.KeenableKey, lw.SpicrawlKey, lw.ProxyManagerURL, lw.ProxyList} {
		_, _ = fmt.Fprintf(credentials, "%d:", len(secret.Reveal()))
		_, _ = credentials.Write([]byte(secret.Reveal()))
	}
	_, _ = fmt.Fprintf(credentials, "%s\x00%s\x00%s\x00%#v", sc.BrowserURL, cfg.AppEnv, strings.Join(cfg.EgressAllowHosts, ","), lw)
	var key [sha256.Size]byte
	credentials.Sum(key[:0])
	sharedWebMu.Lock()
	defer sharedWebMu.Unlock()
	if w, ok := sharedWebs[key]; ok {
		return w, nil
	}
	bc := browserclient.New(sc.BrowserURL, sc.BrowserToken.Reveal(), nil)
	w := sharedWeb{Web: leadweb.New(lw, bc, cfg.AppEnv, cfg.EgressAllowHosts), Browser: bc}
	sharedWebs[key] = w
	return w, nil
}
