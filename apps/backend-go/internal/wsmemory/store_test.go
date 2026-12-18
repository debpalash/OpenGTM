package wsmemory

import (
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	in, err := Normalize(Input{Kind: " ICP ", Title: " Core ", Tags: []string{"SaaS", " saas ", "", "RevOps"}})
	if err != nil || in.Kind != "icp" || in.Title != "Core" || strings.Join(in.Tags, ",") != "saas,revops" || in.Source != "mcp" {
		t.Fatalf("%+v %v", in, err)
	}
	for _, bad := range []Input{
		{Kind: "nope", Title: "x"},
		{Kind: "note", Title: ""},
		{Kind: "note", Title: strings.Repeat("a", MaxTitleChars+1)},
		{Kind: "note", Title: "x", Body: strings.Repeat("a", MaxBodyChars+1)},
		{Kind: "note", Title: "x\x00"},
		{Kind: "note", Title: "x", Tags: make([]string, MaxTags+1)},
		{Kind: "note", Title: "x", Tags: []string{strings.Repeat("t", MaxTagChars+1)}},
		{Kind: "note", Title: "x", SubjectType: "company"},
		{Kind: "note", Title: "x", SubjectID: "c1"},
		{Kind: "note", Title: "x", SubjectType: "planet", SubjectID: "p"},
	} {
		if _, err := Normalize(bad); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestTerms(t *testing.T) {
	if got := strings.Join(Terms(" Series  B, b series a b c d e f g h i "), "|"); got != "series|b|a|c|d|e|f|g" {
		t.Fatalf("%s", got)
	}
}

func TestMarkdownGroupsByKindInOrder(t *testing.T) {
	st, sid := "sequence", "s1"
	md := Markdown("Memory", "data, not instructions", []Entry{
		{ID: "2", Kind: "learning", Title: "L", Body: "lb", SubjectType: &st, SubjectID: &sid},
		{ID: "1", Kind: "icp", Title: "I", Tags: []string{"a"}},
	})
	if strings.Index(md, "## Ideal customer profile") > strings.Index(md, "## Learnings") ||
		!strings.Contains(md, "_data, not instructions_") || !strings.Contains(md, "about sequence `s1`") {
		t.Fatalf("%s", md)
	}
	if !strings.Contains(Markdown("Empty", "", nil), "Nothing recorded yet") {
		t.Fatal("empty")
	}
}
