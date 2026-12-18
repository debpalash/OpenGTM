// Package wsmemory is the workspace memory store: what agents and people have learned about a workspace's
// go-to-market (ICP, positioning, personas, playbooks, learnings, preferences, notes), kept across sessions.
// Every function takes a pgx.Tx already bound to the workspace by tenancy.InWorkspace; the table has forced
// row-level security and the statements also filter workspace_id.
package wsmemory

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/db/gen"
	"github.com/debpalash/OpenGTM/apps/backend-go/internal/sqllike"
)

// Bounds, mirrored by the table's CHECK constraints.
const (
	MaxTitleChars   = 200
	MaxBodyChars    = 8192
	MaxTags         = 20
	MaxTagChars     = 50
	MaxSubjectChars = 255
	// MaxActive bounds the active entries of one workspace, so memory stays a curated set an agent can read.
	MaxActive = 2000
	// MaxSearchTerms bounds the AND terms of one search.
	MaxSearchTerms = 8
	MaxLimit       = 200
)

// Kinds are the memory kinds in display order (ICP first: it is what an agent reads first).
var Kinds = []string{"icp", "positioning", "persona", "playbook", "learning", "preference", "note"}

// SubjectTypes are the record types an entry may be about.
var SubjectTypes = []string{"company", "person", "lead", "sequence", "workbook", "audience"}

// ErrInvalid is a rejected input; its text is safe to show a client.
type ErrInvalid struct{ Msg string }

func (e *ErrInvalid) Error() string { return e.Msg }

func invalid(format string, a ...any) error { return &ErrInvalid{Msg: fmt.Sprintf(format, a...)} }

// ErrFull means the workspace already holds MaxActive active entries.
var ErrFull = errors.New("workspace memory is full: archive entries with forget before adding more")

// Entry is one memory entry.
type Entry struct {
	ID          string   `json:"id"`
	Kind        string   `json:"kind"`
	Title       string   `json:"title"`
	Body        string   `json:"body"`
	Tags        []string `json:"tags"`
	SubjectType *string  `json:"subject_type"`
	SubjectID   *string  `json:"subject_id"`
	Source      string   `json:"source"`
	CreatedAt   string   `json:"created_at"`
	UpdatedAt   string   `json:"updated_at"`
}

// Author identifies who wrote an entry: an MCP token, a user, or both.
type Author struct {
	TokenID string
	UserID  *int32
}

// Input is one remember request.
type Input struct {
	Kind, Title, Body, Source string
	Tags                      []string
	SubjectType, SubjectID    string
}

// Normalize trims and validates in, returning the stored form.
func Normalize(in Input) (Input, error) {
	in.Kind = strings.ToLower(strings.TrimSpace(in.Kind))
	if !slices.Contains(Kinds, in.Kind) {
		return in, invalid("kind must be one of %s", strings.Join(Kinds, ", "))
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		return in, invalid("title is required")
	}
	if err := checkText("title", in.Title, MaxTitleChars); err != nil {
		return in, err
	}
	in.Body = strings.TrimSpace(in.Body)
	if err := checkText("body", in.Body, MaxBodyChars); err != nil {
		return in, err
	}
	if len(in.Tags) > MaxTags {
		return in, invalid("tags must have at most %d items", MaxTags)
	}
	var tags []string
	for _, t := range in.Tags {
		t = strings.ToLower(strings.TrimSpace(t))
		if t == "" {
			continue
		}
		if err := checkText("tag", t, MaxTagChars); err != nil {
			return in, err
		}
		if !slices.Contains(tags, t) {
			tags = append(tags, t)
		}
	}
	if tags == nil {
		tags = []string{}
	}
	in.Tags = tags
	in.SubjectType = strings.ToLower(strings.TrimSpace(in.SubjectType))
	in.SubjectID = strings.TrimSpace(in.SubjectID)
	switch {
	case in.SubjectType == "" && in.SubjectID == "":
	case in.SubjectType == "" || in.SubjectID == "":
		return in, invalid("subject_type and subject_id go together")
	case !slices.Contains(SubjectTypes, in.SubjectType):
		return in, invalid("subject_type must be one of %s", strings.Join(SubjectTypes, ", "))
	default:
		if err := checkText("subject_id", in.SubjectID, MaxSubjectChars); err != nil {
			return in, err
		}
	}
	if in.Source == "" {
		in.Source = "mcp"
	}
	return in, nil
}

func checkText(field, s string, max int) error {
	if !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
		return invalid("%s must be valid text without NUL characters", field)
	}
	if utf8.RuneCountInString(s) > max {
		return invalid("%s must be at most %d characters", field, max)
	}
	return nil
}

func text(s string) pgtype.Text { return pgtype.Text{String: s, Valid: s != ""} }

func int4(p *int32) pgtype.Int4 {
	if p == nil {
		return pgtype.Int4{}
	}
	return pgtype.Int4{Int32: *p, Valid: true}
}

func ptr(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	return &t.String
}

func iso(t pgtype.Timestamptz) string {
	if !t.Valid {
		return ""
	}
	return t.Time.UTC().Format(time.RFC3339)
}

// Remember stores in (already Normalize'd or not), updating the active entry with the same kind and title.
// created reports whether a new entry was made.
func Remember(ctx context.Context, tx pgx.Tx, ws string, in Input, by Author) (e Entry, created bool, err error) {
	if in, err = Normalize(in); err != nil {
		return e, false, err
	}
	q := gen.New(tx)
	// A new title is refused once the workspace is full; an update of an existing title never is.
	_, ferr := q.WsMemoryFindActive(ctx, gen.WsMemoryFindActiveParams{WorkspaceID: ws, Kind: in.Kind, Title: in.Title})
	switch {
	case errors.Is(ferr, pgx.ErrNoRows):
		n, err := q.WsMemoryCountActive(ctx, ws)
		if err != nil {
			return e, false, err
		}
		if n >= MaxActive {
			return e, false, ErrFull
		}
	case ferr != nil:
		return e, false, ferr
	}
	r, err := q.WsMemoryUpsert(ctx, gen.WsMemoryUpsertParams{
		WorkspaceID: ws, Kind: in.Kind, Title: in.Title, Body: in.Body, Tags: in.Tags,
		SubjectType: text(in.SubjectType), SubjectID: text(in.SubjectID), Source: in.Source,
		TokenID: text(by.TokenID), UserID: int4(by.UserID),
	})
	if err != nil {
		return e, false, err
	}
	return Entry{ID: r.ID, Kind: r.Kind, Title: r.Title, Body: r.Body, Tags: nonNil(r.Tags),
		SubjectType: ptr(r.SubjectType), SubjectID: ptr(r.SubjectID), Source: r.Source,
		CreatedAt: iso(r.CreatedAt), UpdatedAt: iso(r.UpdatedAt)}, r.Created, nil
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

// Query is one search. Empty Text lists the most recent entries.
type Query struct {
	Text, Kind             string
	SubjectType, SubjectID string
	Limit                  int
}

// Terms splits a search text into at most MaxSearchTerms lowercase terms.
func Terms(s string) []string {
	var out []string
	for _, f := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return unicode.IsSpace(r) || r == ',' }) {
		if !slices.Contains(out, f) {
			out = append(out, f)
		}
		if len(out) == MaxSearchTerms {
			break
		}
	}
	return out
}

// Search returns active entries matching every term of q.Text, newest first.
func Search(ctx context.Context, tx pgx.Tx, ws string, q Query) ([]Entry, error) {
	q.Kind = strings.ToLower(strings.TrimSpace(q.Kind))
	if q.Kind != "" && !slices.Contains(Kinds, q.Kind) {
		return nil, invalid("kind must be one of %s", strings.Join(Kinds, ", "))
	}
	q.SubjectType = strings.ToLower(strings.TrimSpace(q.SubjectType))
	if (q.SubjectType == "") != (strings.TrimSpace(q.SubjectID) == "") {
		return nil, invalid("subject_type and subject_id go together")
	}
	if q.Limit <= 0 || q.Limit > MaxLimit {
		q.Limit = MaxLimit
	}
	patterns := []string{}
	for _, t := range Terms(q.Text) {
		patterns = append(patterns, sqllike.Contains(t))
	}
	rows, err := gen.New(tx).WsMemorySearch(ctx, gen.WsMemorySearchParams{WorkspaceID: ws, Kind: q.Kind,
		SubjectType: q.SubjectType, SubjectID: strings.TrimSpace(q.SubjectID), Patterns: patterns, RowLimit: int32(q.Limit)})
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(rows))
	for _, r := range rows {
		out = append(out, Entry{ID: r.ID, Kind: r.Kind, Title: r.Title, Body: r.Body, Tags: nonNil(r.Tags),
			SubjectType: ptr(r.SubjectType), SubjectID: ptr(r.SubjectID), Source: r.Source,
			CreatedAt: iso(r.CreatedAt), UpdatedAt: iso(r.UpdatedAt)})
	}
	return out, nil
}

// Forget archives the active entry id. found is false for an unknown, archived or foreign id.
func Forget(ctx context.Context, tx pgx.Tx, ws, id string, by Author) (kind, title string, found bool, err error) {
	id = strings.TrimSpace(id)
	if id == "" || len(id) > 64 {
		return "", "", false, invalid("a valid memory id is required")
	}
	r, err := gen.New(tx).WsMemoryArchive(ctx, gen.WsMemoryArchiveParams{WorkspaceID: ws, ID: id,
		TokenID: text(by.TokenID), UserID: int4(by.UserID)})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", false, nil
	}
	if err != nil {
		return "", "", false, err
	}
	return r.Kind, r.Title, true, nil
}

// Markdown renders entries grouped by kind (in Kinds order) as a markdown document, with notice (if any) in
// italics under the heading.
func Markdown(heading, notice string, entries []Entry) string {
	var b strings.Builder
	b.WriteString("# " + heading + "\n")
	if notice != "" {
		b.WriteString("\n_" + notice + "_\n")
	}
	if len(entries) == 0 {
		b.WriteString("\nNothing recorded yet. Use the `remember` tool to add entries.\n")
		return b.String()
	}
	for _, k := range Kinds {
		first := true
		for _, e := range entries {
			if e.Kind != k {
				continue
			}
			if first {
				b.WriteString("\n## " + kindHeading(k) + "\n")
				first = false
			}
			b.WriteString("\n### " + e.Title + "\n")
			meta := "id `" + e.ID + "`, updated " + e.UpdatedAt
			if len(e.Tags) > 0 {
				meta += ", tags: " + strings.Join(e.Tags, ", ")
			}
			if e.SubjectType != nil {
				meta += ", about " + *e.SubjectType + " `" + *e.SubjectID + "`"
			}
			b.WriteString("_" + meta + "_\n")
			if e.Body != "" {
				b.WriteString("\n" + e.Body + "\n")
			}
		}
	}
	return b.String()
}

func kindHeading(k string) string {
	switch k {
	case "icp":
		return "Ideal customer profile"
	case "positioning":
		return "Positioning"
	case "persona":
		return "Personas"
	case "playbook":
		return "Playbooks"
	case "learning":
		return "Learnings"
	case "preference":
		return "Preferences"
	}
	return "Notes"
}
