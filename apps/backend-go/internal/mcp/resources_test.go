package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func protoServer() *Server {
	s := NewServer(Deps{}, Registry{})
	s.resources = []ResourceSpec{
		{URI: "opengtm://t/ok", Name: "ok", Description: "d", MimeType: "text/markdown", Capability: CapRecordsRead,
			Read: func(context.Context, Deps, Ctx) (string, error) { return "# hello", nil }},
		{URI: "opengtm://t/fail", Name: "fail", MimeType: "text/plain", Capability: CapRecordsRead,
			Read: func(context.Context, Deps, Ctx) (string, error) { return "", errors.New("pg: secret detail") }},
		{URI: "opengtm://t/mem", Name: "mem", MimeType: "text/plain", Capability: "other:read",
			Read: func(context.Context, Deps, Ctx) (string, error) { return "m", nil }},
	}
	s.prompts = []PromptSpec{{Name: "p", Description: "pd", Capability: CapRecordsRead,
		Arguments: []PromptArg{{Name: "company", Required: true}, {Name: "goal"}},
		Render:    func(a map[string]string) string { return "research " + a["company"] + "|" + a["goal"] }}}
	return s
}

func rpc(t *testing.T, s *Server, c Ctx, body string) map[string]any {
	t.Helper()
	got, ok := handle(s, c, body)
	if !ok {
		t.Fatalf("no answer to %s", body)
	}
	var m map[string]any
	if err := json.Unmarshal([]byte(got), &m); err != nil {
		t.Fatalf("%s: %v", got, err)
	}
	return m
}

func TestInitializeAdvertisesResourcesOnlyWhenVisible(t *testing.T) {
	s := protoServer()
	init := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`
	caps := func(c Ctx) map[string]any {
		return rpc(t, s, c, init)["result"].(map[string]any)["capabilities"].(map[string]any)
	}
	if got := caps(Ctx{Capabilities: ReadCaps}); len(got) != 1 || got["tools"] == nil {
		t.Fatalf("leads:read token must keep the tools-only handshake, got %v", got)
	}
	got := caps(Ctx{Capabilities: map[string]bool{CapRecordsRead: true}})
	if got["resources"] == nil || got["prompts"] == nil {
		t.Fatalf("records:read token: %v", got)
	}
}

func TestResourcesListAndReadAreCapabilityFiltered(t *testing.T) {
	s := protoServer()
	c := Ctx{Capabilities: map[string]bool{CapRecordsRead: true}}
	list := rpc(t, s, c, `{"jsonrpc":"2.0","id":1,"method":"resources/list"}`)["result"].(map[string]any)["resources"].([]any)
	if len(list) != 2 {
		t.Fatalf("want 2 visible resources, got %v", list)
	}
	read := rpc(t, s, c, `{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"opengtm://t/ok"}}`)
	content := read["result"].(map[string]any)["contents"].([]any)[0].(map[string]any)
	if content["text"] != "# hello" || content["mimeType"] != "text/markdown" || content["uri"] != "opengtm://t/ok" {
		t.Fatalf("read: %v", read)
	}
	// A resource the token cannot see is not found, never forbidden.
	for _, uri := range []string{"opengtm://t/mem", "opengtm://nope", ""} {
		e := rpc(t, s, c, `{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"`+uri+`"}}`)["error"].(map[string]any)
		if e["code"].(float64) != codeResourceNotFound {
			t.Fatalf("%q: %v", uri, e)
		}
	}
	// Database text is masked.
	e := rpc(t, s, c, `{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"opengtm://t/fail"}}`)["error"].(map[string]any)
	if e["message"] != "internal error" {
		t.Fatalf("error leaked: %v", e)
	}
	// A token that was not advertised resources has no resources/* methods.
	for _, m := range []string{"resources/list", "resources/read", "resources/templates/list", "prompts/list", "prompts/get"} {
		e := rpc(t, s, Ctx{Capabilities: ReadCaps}, `{"jsonrpc":"2.0","id":5,"method":"`+m+`"}`)["error"].(map[string]any)
		if e["code"].(float64) != codeMethodNotFound {
			t.Fatalf("%s for leads:read: %v", m, e)
		}
	}
	tl := rpc(t, s, c, `{"jsonrpc":"2.0","id":6,"method":"resources/templates/list"}`)["result"].(map[string]any)
	if v, ok := tl["resourceTemplates"].([]any); !ok || len(v) != 0 {
		t.Fatalf("templates: %v", tl)
	}
}

func TestPromptsListAndGet(t *testing.T) {
	s := protoServer()
	c := Ctx{Capabilities: map[string]bool{CapRecordsRead: true}}
	list := rpc(t, s, c, `{"jsonrpc":"2.0","id":1,"method":"prompts/list"}`)["result"].(map[string]any)["prompts"].([]any)
	if len(list) != 1 || list[0].(map[string]any)["name"] != "p" {
		t.Fatalf("list: %v", list)
	}
	got := rpc(t, s, c, `{"jsonrpc":"2.0","id":2,"method":"prompts/get","params":{"name":"p","arguments":{"company":" Acme ","extra":"x"}}}`)
	msgs := got["result"].(map[string]any)["messages"].([]any)
	text := msgs[0].(map[string]any)["content"].(map[string]any)["text"]
	if text != "research Acme|" {
		t.Fatalf("render: %v", got)
	}
	for body, want := range map[string]string{
		`{"name":"p","arguments":{}}`:            "argument company is required",
		`{"name":"p","arguments":{"company":5}}`: "argument company must be a string",
		`{"name":"nope"}`:                        "Unknown prompt: nope",
		`{"name":"p","arguments":"x"}`:           "Invalid params",
		`{"name":"p","arguments":{"company":"` + strings.Repeat("a", 2001) + `"}}`: "at most 2000",
	} {
		e := rpc(t, s, c, `{"jsonrpc":"2.0","id":3,"method":"prompts/get","params":`+body+`}`)["error"].(map[string]any)
		if !strings.Contains(e["message"].(string), want) {
			t.Errorf("%s -> %v", body, e)
		}
	}
	// A prompt the token cannot see is unknown.
	s.prompts = append(s.prompts, PromptSpec{Name: "hidden", Capability: "other:read", Render: func(map[string]string) string { return "" }})
	e := rpc(t, s, c, `{"jsonrpc":"2.0","id":4,"method":"prompts/get","params":{"name":"hidden"}}`)
	if e["error"] == nil {
		t.Fatalf("hidden prompt served: %v", e)
	}
}

func TestStdioRevalidatesResourceAndPromptCalls(t *testing.T) {
	for m, want := range map[string]bool{"tools/list": true, "tools/call": true, "resources/read": true,
		"resources/list": true, "prompts/get": true, "ping": false, "initialize": false} {
		if sessionBound(m) != want {
			t.Errorf("%s: %v", m, !want)
		}
	}
}
