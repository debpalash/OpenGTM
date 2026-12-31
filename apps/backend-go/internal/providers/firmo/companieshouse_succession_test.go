package firmo

import (
	"context"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/debpalash/OpenGTM/apps/backend-go/internal/providers"
)

// chRegister answers the four Companies House requests from fixed bodies in
// the documented shape, and lists the paths that were asked for.
type chRegister struct {
	profile, officers, pscs string
	asked                   []string
}

func (r *chRegister) RoundTrip(req *http.Request) (*http.Response, error) {
	r.asked = append(r.asked, req.URL.Path)
	body := r.profile
	switch {
	case req.URL.Path == "/search/companies":
		body = `{"items":[{"company_number":"00123456","company_status":"active","title":"HARGREAVES CASTINGS LIMITED"}]}`
	case strings.HasSuffix(req.URL.Path, "/officers"):
		body = r.officers
	case strings.HasSuffix(req.URL.Path, "/persons-with-significant-control"):
		body = r.pscs
	}
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
}

func (r *chRegister) enrich(t *testing.T, field string) map[string]any {
	t.Helper()
	out, err := companiesHouse{}.Enrich(context.Background(), &http.Client{Transport: r},
		func() (string, error) { return "ctk_ch_0001", nil },
		providers.Input{Lead: map[string]any{"company": "Hargreaves Castings"}, Field: field})
	if err != nil || out.Error != "" {
		t.Fatalf("Enrich: %v %q", err, out.Error)
	}
	got := map[string]any{}
	for _, k := range out.Extra.Keys() {
		got[k], _ = out.Extra.Get(k)
	}
	return got
}

func officerPage(total string, items ...string) string {
	return `{"items":[` + strings.Join(items, ",") + `]` + total + `}`
}

const (
	chProfile = `{"company_name":"HARGREAVES CASTINGS LIMITED","company_number":"00123456","company_status":"active","date_of_creation":"1974-03-01","sic_codes":["24510","25620"]}`
	founder   = `{"name":"HARGREAVES, Jean","officer_role":"director","is_pre_1992_appointment":true,"appointed_before":"1991-06-30"}`
	successor = `{"name":"HARGREAVES, Tom","officer_role":"director","appointed_on":"2015-09-01"}`
	resigned  = `{"name":"OLD, Bob","officer_role":"director","appointed_on":"1980-01-01","resigned_on":"2001-01-01"}`
	secretary = `{"name":"SEC, Sam","officer_role":"secretary","appointed_on":"1979-01-01"}`
	holder    = `{"name":"Mrs Jean Hargreaves","kind":"individual-person-with-significant-control","notified_on":"2016-04-06"}`
	parent    = `{"name":"Castings Group Plc","kind":"corporate-entity-person-with-significant-control","notified_on":"2019-04-06"}`
	exParent  = `{"name":"Old Parent Ltd","kind":"corporate-entity-person-with-significant-control","notified_on":"2016-04-06","ceased_on":"2018-01-01"}`
)

func TestCompaniesHouseSuccessionFields(t *testing.T) {
	r := &chRegister{profile: chProfile, officers: officerPage(`,"total_results":4`, secretary, successor, resigned, founder), pscs: officerPage("", exParent, holder)}
	got := r.enrich(t, "")
	for field, want := range map[string]string{
		"legal_name": "HARGREAVES CASTINGS LIMITED", "founded_year": "1974", "sic_codes": "24510, 25620",
		"director_since": "1991-06-30", "ownership_type": "individuals",
		// The longest-serving director is the contact, also when the register only
		// knows the date the appointment was made before.
		"contact_person": "HARGREAVES, Jean", "contact_title": "Director",
	} {
		if got[field] != want {
			t.Errorf("%s = %v, want %q", field, got[field], want)
		}
	}
}

// A company whose directors all resigned must not offer one of them as its contact.
func TestCompaniesHouseLeavesOutResignedDirectors(t *testing.T) {
	r := &chRegister{profile: chProfile, officers: officerPage("", resigned), pscs: officerPage("", holder)}
	got := r.enrich(t, "")
	if got["contact_person"] != "Mrs Jean Hargreaves" || got["contact_title"] != "Beneficial Owner" {
		t.Errorf("contact = %v, %v", got["contact_person"], got["contact_title"])
	}
	if dms, _ := got["decision_makers"].(string); strings.Contains(dms, "OLD, Bob") {
		t.Errorf("decision_makers = %s", dms)
	}
	if since, ok := got["director_since"]; ok {
		t.Errorf("director_since = %v without a current director", since)
	}
}

func TestCompaniesHouseLeavesOutWhatOnePageCannotShow(t *testing.T) {
	r := &chRegister{profile: chProfile, officers: officerPage(`,"total_results":36`, successor), pscs: officerPage(`,"total_results":36`, holder)}
	got := r.enrich(t, "")
	for _, field := range []string{"director_since", "ownership_type"} {
		if v, ok := got[field]; ok {
			t.Errorf("%s = %v from an incomplete page", field, v)
		}
	}
	if got["contact_person"] != "HARGREAVES, Tom" {
		t.Errorf("contact_person = %v", got["contact_person"])
	}
}

func TestCompaniesHouseOwnershipType(t *testing.T) {
	for _, tc := range []struct{ name, pscs, want string }{
		{"people", officerPage("", holder), "individuals"},
		{"protected person", officerPage("", `{"kind":"super-secure-person-with-significant-control"}`), "individuals"},
		{"company", officerPage("", parent), "companies"},
		{"legal person", officerPage("", `{"name":"A Council","kind":"legal-person-person-with-significant-control"}`), "companies"},
		{"both", officerPage("", holder, parent), "mixed"},
		{"ceased only", officerPage("", exParent), ""},
		{"kind not given", officerPage("", holder, `{"name":"Someone"}`), ""},
		{"nobody", `{"items":[]}`, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &chRegister{profile: chProfile, officers: `{"items":[]}`, pscs: tc.pscs}
			got, _ := r.enrich(t, "ownership_type")["ownership_type"].(string)
			if got != tc.want {
				t.Errorf("ownership_type = %q, want %q", got, tc.want)
			}
		})
	}
}

// A column asks only for the lists its own field needs.
func TestCompaniesHouseRequestsPerField(t *testing.T) {
	const company = "/company/00123456"
	officers, pscs := company+"/officers", company+"/persons-with-significant-control"
	for field, lists := range map[string][]string{
		"legal_name": nil, "sic_codes": nil, "director_since": {officers}, "ownership_type": {pscs},
		"founded_year": {officers, pscs}, "contact_person": {officers, pscs}, "": {officers, pscs},
	} {
		r := &chRegister{profile: chProfile, officers: officerPage("", founder), pscs: officerPage("", holder)}
		r.enrich(t, field)
		if want := append([]string{"/search/companies", company}, lists...); !slices.Equal(r.asked, want) {
			t.Errorf("%q asked %v, want %v", field, r.asked, want)
		}
	}
}
