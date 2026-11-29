package leadweb

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/egress"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/net/publicsuffix"
)

// Interactive website checks only contact public HTTP endpoints. Redirect
// destinations pass the same URL and dial-time checks as the original host.
var profileHTTP = func() *http.Client {
	c := egress.NewClient(nil)
	c.CheckRedirect = func(r *http.Request, via []*http.Request) error {
		if len(via) >= 5 || r.URL.User != nil {
			return errors.New("invalid redirect")
		}
		return egress.CheckURL(r.URL.String(), true)
	}
	return c
}()

func profileResource(ctx context.Context, raw string, limit int64) ([]byte, *url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || egress.CheckURL(raw, true) != nil {
		return nil, nil, errors.New("a public website is required")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
	if err != nil {
		return nil, nil, err
	}
	req.Header.Set("User-Agent", "OpenGTM/1.0 (company profile check)")
	res, err := profileHTTP.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, nil, errors.New("website unavailable")
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, limit))
	return body, res.Request.URL, err
}

// CheckProfile returns a single dated observation. A partial or failed check
// never presents an old title or an old icon as a new observation.
func CheckProfile(ctx context.Context, raw string) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	body, final, err := profileResource(ctx, raw, 768<<10)
	if err != nil {
		return nil, errors.New("website could not be reached")
	}
	src := string(body)
	title, desc := Meta(src)
	if title == "" || IsChallenge(200, src) {
		return nil, errors.New("website did not return a readable page")
	}
	f := map[string]any{"website_check": "Page retrieved", "website_checked_at": time.Now().UTC().Format(time.RFC3339), "website_title": title, "website_description": desc, "website_final_url": final.String(), "source_url": raw}
	initial, _ := url.Parse(raw)
	f["website_host"] = initial.Hostname()
	if d, e := publicsuffix.EffectiveTLDPlusOne(initial.Hostname()); e == nil {
		f["registered_domain"] = d
	}
	icon := ""
	for _, node := range elements(parseHTML(src), func(n *html.Node) bool { return n.DataAtom == atom.Link }) {
		href, ok := attr(node, "href")
		if !ok || href == "" {
			continue
		}
		ref, e := final.Parse(href)
		if e != nil || ref.User != nil || egress.CheckURL(ref.String(), true) != nil {
			continue
		}
		rel, _ := attr(node, "rel")
		for _, value := range strings.Fields(strings.ToLower(rel)) {
			switch value {
			case "canonical":
				f["website_canonical_url"] = ref.String()
			case "icon", "apple-touch-icon":
				if icon == "" || value == "apple-touch-icon" {
					icon = ref.String()
				}
			}
		}
	}
	if icon == "" {
		icon = final.ResolveReference(&url.URL{Path: "/favicon.ico"}).String()
	}
	if rawIcon, _, e := profileResource(ctx, icon, 256<<10); e == nil {
		if data := rasterMark(rawIcon); data != "" {
			f["logo_data"] = data
			f["favicon_source_url"] = icon
		}
	}
	return f, nil
}

func rasterMark(raw []byte) string {
	// Some ICO containers carry a PNG image. Decode only bounded raster input.
	if len(raw) > 22 && bytes.HasPrefix(raw, []byte{0, 0, 1, 0}) {
		if i := bytes.Index(raw, []byte("\x89PNG\r\n\x1a\n")); i >= 0 {
			raw = raw[i:]
		}
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 1024 || cfg.Height > 1024 {
		return ""
	}
	src, _, err := image.Decode(bytes.NewReader(raw))
	if err != nil {
		return ""
	}
	w, h := cfg.Width, cfg.Height
	size := max(w, h)
	if size > 64 {
		w = max(1, w*64/size)
		h = max(1, h*64/size)
	}
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	bounds := src.Bounds()
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			out.Set(x, y, src.At(bounds.Min.X+x*cfg.Width/w, bounds.Min.Y+y*cfg.Height/h))
		}
	}
	var buf bytes.Buffer
	if png.Encode(&buf, out) != nil {
		return ""
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}
