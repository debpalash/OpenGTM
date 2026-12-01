package identity

import (
	"strings"
	"testing"
)

func TestPairingCodesAreUnambiguousAndRandom(t *testing.T) {
	seen := map[string]bool{}
	for range 200 {
		code, err := NewPairingCode()
		if err != nil {
			t.Fatal(err)
		}
		if len(code) != PairingCodeLen || strings.ContainsAny(code, "ILOUilou") || NormalizePairingCode(code) != code {
			t.Fatalf("code %q", code)
		}
		if seen[code] {
			t.Fatalf("code %q repeated", code)
		}
		seen[code] = true
	}
}

func TestNormalizePairingCode(t *testing.T) {
	for in, want := range map[string]string{
		"ABCD-EFGH-JKMN":     "ABCDEFGHJKMN",
		" abcd efgh jkmn\n":  "ABCDEFGHJKMN",
		"O0oI-1lL1-ZZZZ":     "00011111ZZZZ", // look-alikes read as digits
		"ABCDEFGHJKM":        "",             // too short
		"ABCDEFGHJKMNP":      "",             // too long
		"ABCD-EFGH-JKM!":     "",
		"ABCD-EFGH-JKMU":     "", // U is not in the alphabet
		"ＡＢＣＤ-EFGH-JKMN":     "", // full-width letters are not the code
		"":                   "",
		"------------":       "",
		"abcd\tefgh\r\njkmn": "ABCDEFGHJKMN",
	} {
		if got := NormalizePairingCode(in); got != want {
			t.Errorf("NormalizePairingCode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestVerificationCodeIsSixDigits(t *testing.T) {
	for range 50 {
		v, err := newVerificationCode()
		if err != nil || len(v) != 6 || strings.Trim(v, "0123456789") != "" {
			t.Fatalf("%q %v", v, err)
		}
	}
}
