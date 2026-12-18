package mcp

import (
	"encoding/json"
	"errors"
	"strings"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
)

// GTM agent tools (docs/plans/2026-12-17-mcp-gtm-agent-plan.md). Like
// read_more.go, these files are not named tools_*.go: they read domain
// packages directly, always inside Deps.RunInWorkspace (reads) or the write
// pipeline's transaction (writes). They are appended to publicSpecs after the
// extra read tools, so no fixture token's tools/list changes.

// gtmSpecs is the GTM tool catalog, in list order.
func gtmSpecs() []ToolSpec {
	var out []ToolSpec
	for _, s := range [][]ToolSpec{contextSpecs, memorySpecs, peopleSpecs} {
		out = append(out, s...)
	}
	return out
}

// gtmReadTools and gtmWriteTools are the handlers for gtmSpecs.
func gtmReadTools(d Deps) []Tool {
	var out []Tool
	for _, ts := range [][]Tool{contextReadTools(d), memoryReadTools(d), peopleReadTools(d)} {
		out = append(out, ts...)
	}
	return out
}

func gtmWriteTools(d Deps) []WriteTool {
	return memoryWriteTools(d)
}

// schema builds an object input schema: props alternate name, property object.
func schema(required []string, props ...any) *pyjson.Obj {
	o := pyjson.NewObj("type", "object", "properties", pyjson.NewObj(props...))
	if len(required) > 0 {
		r := make([]any, len(required))
		for i, s := range required {
			r[i] = s
		}
		o.Set("required", r)
	}
	return o
}

func strProp(desc string) *pyjson.Obj { return pyjson.NewObj("type", "string", "description", desc) }

func intProp(desc string, def int64) *pyjson.Obj {
	return pyjson.NewObj("type", "integer", "description", desc, "default", def)
}

func enumProp(desc string, values []string) *pyjson.Obj {
	e := make([]any, len(values))
	for i, v := range values {
		e[i] = v
	}
	return pyjson.NewObj("type", "string", "description", desc, "enum", e)
}

func strListProp(desc string) *pyjson.Obj {
	return pyjson.NewObj("type", "array", "items", pyjson.NewObj("type", "string"), "description", desc)
}

func idemProp() *pyjson.Obj {
	return strProp("Optional; a retry with the same key is a no-op.")
}

// marshal renders a tool payload as compact JSON.
func marshal(v any) (string, error) {
	b, err := json.Marshal(v)
	return string(b), err
}

// optString reads an optional string argument, refusing one over max code points.
func optString(a Args, key string, max int) (string, error) {
	s, _, err := a.String(key)
	if err != nil {
		return "", err
	}
	if err := checkLen(key, s, max); err != nil {
		return "", err
	}
	return strings.TrimSpace(s), nil
}

// reqString reads a required non-blank string argument.
func reqString(a Args, key string, max int) (string, error) {
	s, err := optString(a, key, max)
	if err != nil {
		return "", err
	}
	if s == "" {
		return "", &ArgError{Field: key, Want: "a non-empty string"}
	}
	return s, nil
}

// limitArg reads an optional positive limit, defaulting to def and capped at max.
func limitArg(a Args, def, max int64) (int, error) {
	n, msg := boundedLimit(a, def, max)
	if msg != "" {
		return 0, errors.New(msg)
	}
	return int(n), nil
}

// stepCount is the number of steps in a stored sequence steps array (0 when it
// is not an array).
func stepCount(raw json.RawMessage) int {
	var steps []json.RawMessage
	if json.Unmarshal(raw, &steps) != nil {
		return 0
	}
	return len(steps)
}
