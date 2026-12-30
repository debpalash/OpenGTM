// Package jurisdiction resolves the country a cold-email recipient is in and
// refuses the countries gtm/RULES-OF-ENGAGEMENT.md forbids (FORBIDDEN #2: no cold
// email to Germany or Austria, even B2B, because UWG §7(2)(2) wants express
// consent). The block has no override: it is a hard stop in the send path.
//
// Three independent signals are read: the country-code TLD of the email domain,
// the company's country field and the free-text lead location. Any one of them
// pointing at a blocked country blocks the send (a .com address at a German
// company is still German). When no signal names a country the result is
// Unknown: the send is allowed but flagged, because entity and consent checks
// belong to later gates.
package jurisdiction

import (
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Signal sources, in the order they are reported.
const (
	SourceTLD            = "email_tld"
	SourceCompanyCountry = "company_country"
	SourceLocation       = "lead_location"
)

// blocked maps a refused ISO 3166-1 alpha-2 code to the plain-language reason.
var blocked = map[string]string{
	"DE": "blocked: DE, consent required (UWG §7)",
	"AT": "blocked: AT, consent required (UWG §7)",
}

// Input is everything known about where the recipient is. Any field may be empty.
type Input struct {
	Email          string // recipient address; the domain's ccTLD is read
	CompanyCountry string // company country field: a name or an ISO code
	LeadLocation   string // free text such as "Munich, Bavaria, Germany"

	// ExtraCountries and ExtraLocations carry further readings of the same fields
	// (lead row, company entity, record variables). Each is its own signal.
	ExtraCountries []string
	ExtraLocations []string
}

// Signal is one country reading and where it came from.
type Signal struct {
	Country string `json:"country"`
	Source  string `json:"source"`
}

// Result is the decision. Country is the blocked country when Blocked, otherwise
// the best-known country ("" when Unknown).
type Result struct {
	Country string   `json:"country"`
	Source  string   `json:"source"`
	Blocked bool     `json:"blocked"`
	Unknown bool     `json:"unknown"`
	Reason  string   `json:"reason"`
	Signals []Signal `json:"signals,omitempty"`
}

// Resolve reads every signal and decides.
func Resolve(in Input) Result {
	var sigs []Signal
	if c := tldCountry(in.Email); c != "" {
		sigs = append(sigs, Signal{c, SourceTLD})
	}
	if c := CountryCode(in.CompanyCountry); c != "" {
		sigs = append(sigs, Signal{c, SourceCompanyCountry})
	}
	for _, v := range in.ExtraCountries {
		if c := CountryCode(v); c != "" {
			sigs = append(sigs, Signal{c, SourceCompanyCountry})
		}
	}
	for _, v := range append([]string{in.LeadLocation}, in.ExtraLocations...) {
		if c := locationCountry(v); c != "" {
			sigs = append(sigs, Signal{c, SourceLocation})
		}
	}
	res := Result{Signals: sigs}
	for _, s := range sigs {
		if reason, ok := blocked[s.Country]; ok {
			res.Country, res.Source, res.Blocked, res.Reason = s.Country, s.Source, true, reason
			return res
		}
	}
	if len(sigs) == 0 {
		res.Unknown = true
		res.Reason = "country unknown: allowed, flagged for review"
		return res
	}
	res.Country, res.Source = sigs[0].Country, sigs[0].Source
	return res
}

// IsBlocked reports whether a country code is refused.
func IsBlocked(code string) bool { _, ok := blocked[strings.ToUpper(code)]; return ok }

// tldCountry reads the country-code TLD of the address's domain ("" for generic
// TLDs and for .eu, which names no country).
func tldCountry(email string) string {
	i := strings.LastIndex(email, "@")
	if i < 0 {
		return ""
	}
	domain := strings.ToLower(strings.TrimSpace(strings.TrimRight(email[i+1:], ". >")))
	j := strings.LastIndex(domain, ".")
	if j < 0 {
		return ""
	}
	tld := domain[j+1:]
	if tld == "uk" {
		return "GB"
	}
	if len(tld) == 2 && tld != "eu" && tld[0] >= 'a' && tld[0] <= 'z' && tld[1] >= 'a' && tld[1] <= 'z' {
		return strings.ToUpper(tld)
	}
	return ""
}

// CountryCode turns a country field ("Germany", "de", "Deutschland") into an
// ISO alpha-2 code, "" when unrecognised.
func CountryCode(s string) string {
	k := fold(s)
	if k == "" {
		return ""
	}
	if c, ok := names[k]; ok {
		return c
	}
	if len(k) == 2 {
		if c, ok := codes[strings.ToUpper(k)]; ok {
			return c
		}
	}
	return ""
}

// locationCountry finds a country in free text: each comma-separated segment is
// tried from the last (a bare two-letter code counts only when the text has
// several segments), then known DE/AT names are searched as whole phrases.
func locationCountry(loc string) string {
	if strings.TrimSpace(loc) == "" {
		return ""
	}
	parts := strings.FieldsFunc(loc, func(r rune) bool { return r == ',' || r == ';' || r == '\n' || r == '|' })
	for i := len(parts) - 1; i >= 0; i-- {
		p := strings.TrimSpace(parts[i])
		if c := CountryCode(p); c != "" && (len(p) != 2 || len(parts) > 1) {
			return c
		}
	}
	padded := " " + fold(loc) + " "
	for _, b := range []string{"germany", "deutschland", "austria", "osterreich", "oesterreich"} {
		if strings.Contains(padded, " "+b+" ") {
			return names[b]
		}
	}
	return ""
}

// fold lowercases, strips accents and punctuation, and collapses spaces, so
// "Österreich" and "Germany." compare alike ("oesterreich" is listed too).
func fold(s string) string {
	d := norm.NFD.String(strings.ToLower(s))
	var b strings.Builder
	space := false
	for _, r := range d {
		switch {
		case unicode.Is(unicode.Mn, r):
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			b.WriteRune(r)
			space = false
		default:
			if !space && b.Len() > 0 {
				b.WriteByte(' ')
				space = true
			}
		}
	}
	return strings.TrimSpace(b.String())
}

var names = map[string]string{
	"germany": "DE", "deutschland": "DE", "federal republic of germany": "DE", "bundesrepublik deutschland": "DE", "allemagne": "DE", "alemania": "DE",
	"austria": "AT", "osterreich": "AT", "oesterreich": "AT", "autriche": "AT",
	"united states": "US", "united states of america": "US", "usa": "US", "america": "US",
	"united kingdom": "GB", "great britain": "GB", "england": "GB", "scotland": "GB", "wales": "GB", "northern ireland": "GB",
	"france": "FR", "spain": "ES", "italy": "IT", "netherlands": "NL", "the netherlands": "NL", "belgium": "BE",
	"switzerland": "CH", "schweiz": "CH", "ireland": "IE", "portugal": "PT", "poland": "PL", "sweden": "SE", "norway": "NO",
	"denmark": "DK", "finland": "FI", "czech republic": "CZ", "czechia": "CZ", "hungary": "HU", "luxembourg": "LU",
	"canada": "CA", "australia": "AU", "new zealand": "NZ", "india": "IN", "singapore": "SG", "japan": "JP", "china": "CN",
	"brazil": "BR", "mexico": "MX", "south africa": "ZA", "israel": "IL", "united arab emirates": "AE", "uae": "AE",
}

var codes = func() map[string]string {
	m := map[string]string{}
	for _, c := range names {
		m[c] = c
	}
	for _, c := range []string{"GR", "RO", "BG", "HR", "SK", "SI", "LT", "LV", "EE", "KR", "TR", "AR", "CL", "CO", "ID", "PH", "VN", "TH", "MY", "NG", "KE", "EG"} {
		m[c] = c
	}
	return m
}()
