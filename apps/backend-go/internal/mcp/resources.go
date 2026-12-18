package mcp

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/mcp/pyjson"
)

// MCP resources and prompts (resources/*, prompts/*). Both are filtered by the
// token's capabilities exactly like tools/list, and initialize advertises them
// only to a token that can see at least one, so a leads:read-only token keeps
// the byte-for-byte Python handshake.

// codeResourceNotFound is the MCP "resource not found" JSON-RPC error code.
const codeResourceNotFound = -32002

// ResourceSpec is one readable workspace resource. Read runs under the tool
// timeout, reads through Deps.RunInWorkspace and follows the Tool.Handler
// safe-error contract.
type ResourceSpec struct {
	URI, Name, Description, MimeType, Capability string
	Read                                         func(ctx context.Context, d Deps, c Ctx) (string, error)
}

// PromptArg is one declared prompt argument.
type PromptArg struct {
	Name, Description string
	Required          bool
}

// PromptSpec is one prompt template. Render receives only declared arguments
// (strings), with every required one present and non-empty.
type PromptSpec struct {
	Name, Description, Capability string
	Arguments                     []PromptArg
	Render                        func(args map[string]string) string
}

// resourceSpecs is every resource, in list order.
func resourceSpecs() []ResourceSpec {
	return append(contextResources(), memoryResources()...)
}

// promptSpecs is every prompt, in list order.
func promptSpecs() []PromptSpec { return gtmPrompts }

func (s *Server) visibleResources(c Ctx) []ResourceSpec {
	var out []ResourceSpec
	for _, r := range s.resources {
		if c.Has(r.Capability) {
			out = append(out, r)
		}
	}
	return out
}

func (s *Server) visiblePrompts(c Ctx) []PromptSpec {
	var out []PromptSpec
	for _, p := range s.prompts {
		if c.Has(p.Capability) {
			out = append(out, p)
		}
	}
	return out
}

// initCapabilities is the initialize "capabilities" object for c.
func (s *Server) initCapabilities(c Ctx) *pyjson.Obj {
	caps := pyjson.NewObj("tools", pyjson.NewObj("listChanged", false))
	if len(s.visibleResources(c)) > 0 {
		caps.Set("resources", pyjson.NewObj("subscribe", false, "listChanged", false))
	}
	if len(s.visiblePrompts(c)) > 0 {
		caps.Set("prompts", pyjson.NewObj("listChanged", false))
	}
	return caps
}

func (s *Server) listResources(c Ctx) *pyjson.Obj {
	out := []any{}
	for _, r := range s.visibleResources(c) {
		out = append(out, pyjson.NewObj("uri", r.URI, "name", r.Name, "description", r.Description, "mimeType", r.MimeType))
	}
	return pyjson.NewObj("resources", out)
}

func (s *Server) listPrompts(c Ctx) *pyjson.Obj {
	out := []any{}
	for _, p := range s.visiblePrompts(c) {
		args := []any{}
		for _, a := range p.Arguments {
			args = append(args, pyjson.NewObj("name", a.Name, "description", a.Description, "required", a.Required))
		}
		out = append(out, pyjson.NewObj("name", p.Name, "description", p.Description, "arguments", args))
	}
	return pyjson.NewObj("prompts", out)
}

// readResource answers resources/read. A resource the token cannot see is
// "not found", never "forbidden", so the catalog is not probed by error text.
func (s *Server) readResource(ctx context.Context, c Ctx, params map[string]any) (*pyjson.Obj, *rpcError) {
	uri, _ := params["uri"].(string)
	var spec *ResourceSpec
	for _, r := range s.visibleResources(c) {
		if r.URI == uri {
			spec = &r
			break
		}
	}
	if spec == nil {
		return nil, &rpcError{codeResourceNotFound, "Resource not found"}
	}
	cctx, cancel := context.WithTimeout(ctx, s.timeout())
	defer cancel()
	text, err := func() (text string, err error) {
		defer func() {
			if r := recover(); r != nil {
				slog.Error("mcp resource panic", "uri", spec.URI, "panic", fmt.Sprint(r))
				err = errInternal
			}
		}()
		return spec.Read(cctx, s.d, c)
	}()
	if err != nil {
		msg := safeErrorText(err)
		if errors.Is(cctx.Err(), context.DeadlineExceeded) {
			msg = "resource read timed out"
		}
		return nil, &rpcError{codeInternalError, msg}
	}
	return pyjson.NewObj("contents", []any{pyjson.NewObj("uri", spec.URI, "mimeType", spec.MimeType, "text", text)}), nil
}

// maxPromptArgChars bounds one prompt argument value.
const maxPromptArgChars = 2000

// getPrompt answers prompts/get.
func (s *Server) getPrompt(c Ctx, params map[string]any) (*pyjson.Obj, *rpcError) {
	name, _ := params["name"].(string)
	var spec *PromptSpec
	for _, p := range s.visiblePrompts(c) {
		if p.Name == name {
			spec = &p
			break
		}
	}
	if spec == nil {
		return nil, &rpcError{codeInvalidParams, "Unknown prompt: " + name}
	}
	raw := map[string]any{}
	if v, ok := params["arguments"]; ok && v != nil {
		m, isMap := v.(map[string]any)
		if !isMap {
			return nil, &rpcError{codeInvalidParams, "Invalid params"}
		}
		raw = m
	}
	args := map[string]string{}
	for _, a := range spec.Arguments {
		v, present := raw[a.Name]
		str, isStr := v.(string)
		if present && v != nil && !isStr {
			return nil, &rpcError{codeInvalidParams, "argument " + a.Name + " must be a string"}
		}
		str = strings.TrimSpace(str)
		if len([]rune(str)) > maxPromptArgChars {
			return nil, &rpcError{codeInvalidParams, fmt.Sprintf("argument %s must be at most %d characters", a.Name, maxPromptArgChars)}
		}
		if a.Required && str == "" {
			return nil, &rpcError{codeInvalidParams, "argument " + a.Name + " is required"}
		}
		if str != "" {
			args[a.Name] = str
		}
	}
	msg := pyjson.NewObj("role", "user", "content", pyjson.NewObj("type", "text", "text", spec.Render(args)))
	return pyjson.NewObj("description", spec.Description, "messages", []any{msg}), nil
}
