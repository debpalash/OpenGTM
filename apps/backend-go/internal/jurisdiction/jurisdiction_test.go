package jurisdiction

import "testing"

func TestResolve(t *testing.T) {
	cases := []struct {
		name    string
		in      Input
		country string
		source  string
		blocked bool
		unknown bool
	}{
		{"de tld", Input{Email: "a@firma.de"}, "DE", SourceTLD, true, false},
		{"at tld uppercase", Input{Email: "A@Firma.AT"}, "AT", SourceTLD, true, false},
		{"com with german company", Input{Email: "a@x.com", CompanyCountry: "Germany"}, "DE", SourceCompanyCountry, true, false},
		{"company code", Input{Email: "a@x.com", CompanyCountry: "at"}, "AT", SourceCompanyCountry, true, false},
		{"deutschland", Input{CompanyCountry: "Deutschland"}, "DE", SourceCompanyCountry, true, false},
		{"osterreich accents", Input{CompanyCountry: "Österreich"}, "AT", SourceCompanyCountry, true, false},
		{"location last segment", Input{LeadLocation: "Munich, Bavaria, Germany"}, "DE", SourceLocation, true, false},
		{"location code", Input{LeadLocation: "Vienna, AT"}, "AT", SourceLocation, true, false},
		{"location phrase", Input{LeadLocation: "Office in Austria near Vienna"}, "AT", SourceLocation, true, false},
		{"one blocked signal wins over allowed", Input{Email: "a@x.fr", LeadLocation: "Berlin, Germany"}, "DE", SourceLocation, true, false},
		{"allowed", Input{Email: "a@x.fr", CompanyCountry: "France"}, "FR", SourceTLD, false, false},
		{"uk tld", Input{Email: "a@x.co.uk"}, "GB", SourceTLD, false, false},
		{"unknown", Input{Email: "a@x.com"}, "", "", false, true},
		{"eu is no country", Input{Email: "a@x.eu"}, "", "", false, true},
		{"empty", Input{}, "", "", false, true},
		{"bare AT is not a code without context", Input{LeadLocation: "AT"}, "", "", false, true},
	}
	for _, c := range cases {
		got := Resolve(c.in)
		if got.Country != c.country || got.Source != c.source || got.Blocked != c.blocked || got.Unknown != c.unknown {
			t.Errorf("%s: got %+v", c.name, got)
		}
		if c.blocked && got.Reason == "" {
			t.Errorf("%s: blocked without a reason", c.name)
		}
	}
}

func TestReasonText(t *testing.T) {
	if r := Resolve(Input{Email: "a@x.de"}).Reason; r != "blocked: DE, consent required (UWG §7)" {
		t.Fatalf("reason %q", r)
	}
}
