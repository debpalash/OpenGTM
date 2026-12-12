package config

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"reflect"
	"strings"
	"testing"
)

func pkcs8PEM(t *testing.T, key any) string {
	t.Helper()
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
}

func testKeys(t *testing.T) (rsaPEM, ecPEM string) {
	t.Helper()
	rk, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	ek, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pkcs8PEM(t, rk), pkcs8PEM(t, ek)
}

func serviceAccount(t *testing.T, key string, over map[string]string) string {
	t.Helper()
	m := map[string]string{"type": "service_account", "project_id": "opengtm-test",
		"client_email": "push@opengtm-test.iam.gserviceaccount.com", "private_key": key,
		"token_uri": "https://oauth2.googleapis.com/token"}
	for k, v := range over {
		if v == "" {
			delete(m, k)
		} else {
			m[k] = v
		}
	}
	b, _ := json.Marshal(m)
	return string(b)
}

func noFiles(string) ([]byte, error) { return nil, errors.New("no such file") }

func TestPushIsOffWithNothingConfigured(t *testing.T) {
	p, err := PushFrom(envOf(nil), noFiles)
	if err != nil || p.Enabled() || p.FCM != nil || p.APNs != nil || len(p.Platforms()) != 0 {
		t.Fatalf("%+v %v", p, err)
	}
	// Tuning variables alone do not turn APNs on.
	p, err = PushFrom(envOf(map[string]string{"PUSH_APNS_TOPIC": "com.example.app", "PUSH_APNS_SANDBOX": "true"}), noFiles)
	if err != nil || p.Enabled() {
		t.Fatalf("%+v %v", p, err)
	}
}

func TestPushReadsBothProviders(t *testing.T) {
	rsaPEM, ecPEM := testKeys(t)
	files := map[string]string{"/run/secrets/fcm.json": serviceAccount(t, rsaPEM, map[string]string{"token_uri": ""}), "/run/secrets/apns.p8": ecPEM}
	read := func(name string) ([]byte, error) {
		if v, ok := files[name]; ok {
			return []byte(v), nil
		}
		return nil, errors.New("no such file")
	}
	p, err := PushFrom(envOf(map[string]string{
		"PUSH_FCM_CREDENTIALS_FILE": "/run/secrets/fcm.json",
		"PUSH_APNS_KEY_FILE":        "/run/secrets/apns.p8", "PUSH_APNS_KEY_ID": "ABC123DEFG", "PUSH_APNS_TEAM_ID": "TEAM123456",
	}), read)
	if err != nil {
		t.Fatal(err)
	}
	if !p.Enabled() || !reflect.DeepEqual(p.Platforms(), []string{"android", "ios"}) {
		t.Fatalf("platforms %v", p.Platforms())
	}
	if p.FCM.ProjectID != "opengtm-test" || p.FCM.ClientEmail != "push@opengtm-test.iam.gserviceaccount.com" ||
		p.FCM.TokenURI != "https://oauth2.googleapis.com/token" || p.FCM.Key == nil {
		t.Fatalf("fcm %+v", p.FCM)
	}
	if p.APNs.KeyID != "ABC123DEFG" || p.APNs.TeamID != "TEAM123456" || p.APNs.Topic != "dev.opengtm.mobile" || p.APNs.Sandbox || p.APNs.Key == nil {
		t.Fatalf("apns %+v", p.APNs)
	}
}

func TestPushInlineValuesAndSandbox(t *testing.T) {
	rsaPEM, ecPEM := testKeys(t)
	p, err := PushFrom(envOf(map[string]string{
		"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, rsaPEM, nil),
		// A key pasted into one .env line: literal \n sequences.
		"PUSH_APNS_KEY": strings.ReplaceAll(strings.TrimSpace(ecPEM), "\n", `\n`), "PUSH_APNS_KEY_ID": "ABC123DEFG",
		"PUSH_APNS_TEAM_ID": "TEAM123456", "PUSH_APNS_TOPIC": "com.example.gtm", "PUSH_APNS_SANDBOX": "true",
	}), noFiles)
	if err != nil {
		t.Fatal(err)
	}
	if p.FCM == nil || p.APNs == nil || p.APNs.Topic != "com.example.gtm" || !p.APNs.Sandbox {
		t.Fatalf("%+v", p)
	}
}

// A provider that is half configured must stop the process, with a message that names the variable and
// never the key.
func TestPushRejectsBrokenSettingsWithoutEchoingSecrets(t *testing.T) {
	rsaPEM, ecPEM := testKeys(t)
	apns := func(over map[string]string) map[string]string {
		m := map[string]string{"PUSH_APNS_KEY": ecPEM, "PUSH_APNS_KEY_ID": "ABC123DEFG", "PUSH_APNS_TEAM_ID": "TEAM123456"}
		for k, v := range over {
			m[k] = v
		}
		return m
	}
	for name, tc := range map[string]struct {
		env  map[string]string
		want string
	}{
		"fcm not json":        {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": "not json"}, "PUSH_FCM_CREDENTIALS_JSON"},
		"fcm missing file":    {map[string]string{"PUSH_FCM_CREDENTIALS_FILE": "/missing.json"}, "PUSH_FCM_CREDENTIALS_FILE"},
		"fcm both":            {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": "{}", "PUSH_FCM_CREDENTIALS_FILE": "/x"}, "only one of"},
		"fcm no project":      {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, rsaPEM, map[string]string{"project_id": ""})}, "project_id"},
		"fcm user credential": {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, rsaPEM, map[string]string{"type": "authorized_user"})}, "service_account"},
		"fcm http token uri":  {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, rsaPEM, map[string]string{"token_uri": "http://169.254.169.254/token"})}, "token_uri"},
		"fcm ec key":          {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, ecPEM, nil)}, "RSA"},
		"fcm garbage key":     {map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte{0, 0, 0}})), nil)}, "private_key"},
		"apns no key":         {map[string]string{"PUSH_APNS_KEY_ID": "ABC123DEFG", "PUSH_APNS_TEAM_ID": "TEAM123456"}, "PUSH_APNS_KEY_FILE"},
		"apns no key id":      {apns(map[string]string{"PUSH_APNS_KEY_ID": ""}), "PUSH_APNS_KEY_ID"},
		"apns bad team id":    {apns(map[string]string{"PUSH_APNS_TEAM_ID": "short"}), "PUSH_APNS_TEAM_ID"},
		"apns rsa key":        {apns(map[string]string{"PUSH_APNS_KEY": rsaPEM}), "P-256"},
		"apns bad topic":      {apns(map[string]string{"PUSH_APNS_TOPIC": "not a bundle id"}), "PUSH_APNS_TOPIC"},
		"apns bad sandbox":    {apns(map[string]string{"PUSH_APNS_SANDBOX": "maybe"}), "PUSH_APNS_SANDBOX"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := PushFrom(envOf(tc.env), noFiles)
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want mention of %q", err, tc.want)
			}
			if strings.Contains(err.Error(), "BEGIN") || strings.Contains(err.Error(), "MII") {
				t.Fatalf("error echoes key material: %v", err)
			}
		})
	}
}

func TestPushSettingsNeverRenderKeys(t *testing.T) {
	rsaPEM, _ := testKeys(t)
	p, err := PushFrom(envOf(map[string]string{"PUSH_FCM_CREDENTIALS_JSON": serviceAccount(t, rsaPEM, nil)}), noFiles)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{fmt.Sprint(p), fmt.Sprintf("%v %+v %s", p, p, p), slog.AnyValue(p).Resolve().String()} {
		if !strings.Contains(s, "push{platforms=android}") || strings.Contains(s, "0x") || strings.Contains(s, "iam.gserviceaccount") {
			t.Fatalf("rendering: %s", s)
		}
	}
}

func TestAppLinks(t *testing.T) {
	a, err := AppLinksFrom(envOf(nil))
	if err != nil || a.AndroidPackage != "dev.opengtm.mobile" || a.AndroidFingerprints != nil || a.IOSAppIDs != nil {
		t.Fatalf("%+v %v", a, err)
	}
	fp := strings.TrimSuffix(strings.Repeat("ab:", 32), ":")
	a, err = AppLinksFrom(envOf(map[string]string{
		"APP_LINKS_ANDROID_PACKAGE":             "com.example.gtm",
		"APP_LINKS_ANDROID_SHA256_FINGERPRINTS": fp + " , " + strings.ToUpper(fp),
		"APP_LINKS_IOS_APP_IDS":                 "TEAM123456.dev.opengtm.mobile, TEAM123456.com.example.gtm",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if a.AndroidPackage != "com.example.gtm" || !reflect.DeepEqual(a.AndroidFingerprints, []string{strings.ToUpper(fp), strings.ToUpper(fp)}) ||
		!reflect.DeepEqual(a.IOSAppIDs, []string{"TEAM123456.dev.opengtm.mobile", "TEAM123456.com.example.gtm"}) {
		t.Fatalf("%+v", a)
	}
	for name, env := range map[string]map[string]string{
		"APP_LINKS_ANDROID_SHA256_FINGERPRINTS": {"APP_LINKS_ANDROID_SHA256_FINGERPRINTS": "ab:cd"},
		"APP_LINKS_IOS_APP_IDS":                 {"APP_LINKS_IOS_APP_IDS": "dev.opengtm.mobile"},
		"APP_LINKS_ANDROID_PACKAGE":             {"APP_LINKS_ANDROID_PACKAGE": "not a package"},
	} {
		if _, err := AppLinksFrom(envOf(env)); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s: err = %v", name, err)
		}
	}
	// Hex without colons is not what keytool prints: refuse rather than publish a file Android ignores.
	if _, err := AppLinksFrom(envOf(map[string]string{"APP_LINKS_ANDROID_SHA256_FINGERPRINTS": strings.Repeat("ab", 32)})); err == nil {
		t.Error("fingerprint without colons accepted")
	}
}
