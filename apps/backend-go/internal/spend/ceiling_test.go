package spend

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

func TestCeilingFrom(t *testing.T) {
	env := func(v string) func(string) string {
		return func(string) string { return v }
	}
	null := pgtype.Float8{}
	set := func(f float64) pgtype.Float8 { return pgtype.Float8{Float64: f, Valid: true} }
	cases := []struct {
		name    string
		v       pgtype.Float8
		env     string
		want    float64
		wantDef bool
	}{
		{"unset defaults to 10", null, "", 10, true},
		{"env raises default", null, "25.5", 25.5, true},
		{"env 0 means unlimited default", null, "0", 0, true},
		{"malformed env keeps 10", null, "abc", 10, true},
		{"negative env keeps 10", null, "-3", 10, true},
		{"stored value wins", set(2), "50", 2, false},
		{"explicit unlimited stays unlimited", set(0), "", 0, false},
	}
	for _, c := range cases {
		got, def := CeilingFrom(c.v, env(c.env))
		if got != c.want || def != c.wantDef {
			t.Errorf("%s: got (%v,%v) want (%v,%v)", c.name, got, def, c.want, c.wantDef)
		}
	}
}
