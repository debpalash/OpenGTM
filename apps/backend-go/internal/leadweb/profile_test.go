package leadweb

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"strings"
	"testing"
)

type profileTransport func(*http.Request) (*http.Response, error)

func (f profileTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestProfileMetadataAndOfflineMark(t *testing.T) {
	client := profileHTTP
	defer func() { profileHTTP = client }()
	src := image.NewNRGBA(image.Rect(0, 0, 96, 64))
	src.Set(3, 2, color.White)
	var icon bytes.Buffer
	if err := png.Encode(&icon, src); err != nil {
		t.Fatal(err)
	}
	profileHTTP = &http.Client{Transport: profileTransport(func(req *http.Request) (*http.Response, error) {
		var body io.Reader
		switch req.URL.Path {
		case "/about":
			body = strings.NewReader("<title>Company home</title><meta name='description' content='Builds trains'><link rel='canonical' href='/en'><link rel='icon' href='/mark.png'>" + strings.Repeat(" ", 512) + "<footer>Corporate information and contact details.</footer>")
		case "/mark.png":
			body = bytes.NewReader(icon.Bytes())
		default:
			t.Fatalf("unexpected resource %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(body), Request: req}, nil
	})}
	result, err := CheckProfile(context.Background(), "https://corporate.example.co.uk/about")
	if err != nil {
		t.Fatal(err)
	}
	if result["registered_domain"] != "example.co.uk" || result["website_description"] != "Builds trains" || result["website_canonical_url"] != "https://corporate.example.co.uk/en" || !strings.HasPrefix(result["logo_data"].(string), "data:image/png;base64,") {
		t.Fatalf("wrong profile facts: %v", result)
	}
	if rasterMark([]byte("<svg/>")) != "" {
		t.Fatal("unexpected active image")
	}
}
