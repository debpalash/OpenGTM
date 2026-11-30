package config

import (
	"crypto/ecdsa"
	"crypto/rsa"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"regexp"
	"strings"
)

// DefaultMobileAppID is the bundle id / package name of the published phone apps.
const DefaultMobileAppID = "dev.opengtm.mobile"

// FCMSettings are the Firebase Cloud Messaging (HTTP v1) credentials of the operator's own Firebase project,
// read from its service-account JSON. Nil on PushSettings when PUSH_FCM_CREDENTIALS_* is unset.
type FCMSettings struct {
	ProjectID   string
	ClientEmail string
	TokenURI    string
	Key         *rsa.PrivateKey
}

// APNsSettings are the Apple Push Notification service token credentials (.p8 key) of the operator's own
// Apple developer team. Nil on PushSettings when no PUSH_APNS_* variable is set.
type APNsSettings struct {
	KeyID   string
	TeamID  string
	Topic   string // the app's bundle id
	Sandbox bool
	Key     *ecdsa.PrivateKey
}

// PushSettings is the opt-in phone notification configuration, read by the api and the worker. With neither
// provider configured the feature is off.
type PushSettings struct {
	FCM  *FCMSettings
	APNs *APNsSettings
}

// Enabled reports whether any provider is configured.
func (p PushSettings) Enabled() bool { return p.FCM != nil || p.APNs != nil }

// Platforms lists the configured device platforms, sorted.
func (p PushSettings) Platforms() []string {
	out := []string{}
	if p.FCM != nil {
		out = append(out, "android")
	}
	if p.APNs != nil {
		out = append(out, "ios")
	}
	return out
}

// String never renders key material.
func (p PushSettings) String() string {
	return "push{platforms=" + strings.Join(p.Platforms(), ",") + "}"
}

// Format and LogValue keep the keys out of every fmt verb and of slog.
func (p PushSettings) Format(f fmt.State, _ rune) { _, _ = f.Write([]byte(p.String())) }
func (p PushSettings) LogValue() slog.Value       { return slog.StringValue(p.String()) }

// LoadPush reads PUSH_FCM_* and PUSH_APNS_* from the process environment.
func LoadPush() (PushSettings, error) { return PushFrom(os.Getenv, os.ReadFile) }

// PushFrom reads the push settings. Nothing set: the zero value (feature off). A provider that is partly or
// wrongly configured is an error naming the variable, never its value, so the process refuses to start
// instead of silently dropping notifications.
func PushFrom(get func(string) string, readFile func(string) ([]byte, error)) (PushSettings, error) {
	var p PushSettings
	val := func(k string) string { return strings.TrimSpace(get(k)) }

	raw, src, err := inlineOrFile(val, readFile, "PUSH_FCM_CREDENTIALS_JSON", "PUSH_FCM_CREDENTIALS_FILE")
	if err != nil {
		return p, err
	}
	if raw != "" {
		var sa struct {
			Type        string `json:"type"`
			ProjectID   string `json:"project_id"`
			ClientEmail string `json:"client_email"`
			PrivateKey  string `json:"private_key"`
			TokenURI    string `json:"token_uri"`
		}
		if json.Unmarshal([]byte(raw), &sa) != nil {
			return p, fmt.Errorf("config: %s: not a service-account JSON document", src)
		}
		if sa.Type != "" && sa.Type != "service_account" {
			return p, fmt.Errorf("config: %s: type must be service_account", src)
		}
		if sa.ProjectID == "" || sa.ClientEmail == "" || sa.PrivateKey == "" {
			return p, fmt.Errorf("config: %s: project_id, client_email and private_key are required", src)
		}
		if sa.TokenURI == "" {
			sa.TokenURI = "https://oauth2.googleapis.com/token"
		}
		if u, err := url.Parse(sa.TokenURI); err != nil || u.Scheme != "https" || u.Host == "" {
			return p, fmt.Errorf("config: %s: token_uri must be an https URL", src)
		}
		key, err := parsePKCS8(sa.PrivateKey)
		if err != nil {
			return p, fmt.Errorf("config: %s: private_key is not a PEM PKCS#8 key", src)
		}
		rk, ok := key.(*rsa.PrivateKey)
		if !ok {
			return p, fmt.Errorf("config: %s: private_key must be an RSA key", src)
		}
		p.FCM = &FCMSettings{ProjectID: sa.ProjectID, ClientEmail: sa.ClientEmail, TokenURI: sa.TokenURI, Key: rk}
	}

	apnsKeys := []string{"PUSH_APNS_KEY", "PUSH_APNS_KEY_FILE", "PUSH_APNS_KEY_ID", "PUSH_APNS_TEAM_ID"}
	any := false
	for _, k := range apnsKeys {
		any = any || val(k) != ""
	}
	if !any {
		return p, nil
	}
	pemKey, src, err := inlineOrFile(val, readFile, "PUSH_APNS_KEY", "PUSH_APNS_KEY_FILE")
	if err != nil {
		return p, err
	}
	if pemKey == "" {
		return p, errors.New("config: PUSH_APNS_KEY_FILE (or PUSH_APNS_KEY) is required when APNs is configured")
	}
	a := &APNsSettings{KeyID: val("PUSH_APNS_KEY_ID"), TeamID: val("PUSH_APNS_TEAM_ID"), Topic: val("PUSH_APNS_TOPIC")}
	for k, v := range map[string]string{"PUSH_APNS_KEY_ID": a.KeyID, "PUSH_APNS_TEAM_ID": a.TeamID} {
		if !appleID.MatchString(v) {
			return p, fmt.Errorf("config: %s: required, 10 letters or digits", k)
		}
	}
	if a.Topic == "" {
		a.Topic = DefaultMobileAppID
	}
	if !bundleID.MatchString(a.Topic) {
		return p, errors.New("config: PUSH_APNS_TOPIC: not a bundle id")
	}
	if a.Sandbox, err = boolVar(get, "PUSH_APNS_SANDBOX", false); err != nil {
		return p, err
	}
	key, err := parsePKCS8(pemKey)
	if err != nil {
		return p, fmt.Errorf("config: %s: not a PEM PKCS#8 key (.p8)", src)
	}
	ek, ok := key.(*ecdsa.PrivateKey)
	if !ok || ek.Curve.Params().BitSize != 256 {
		return p, fmt.Errorf("config: %s: must be a P-256 EC key", src)
	}
	a.Key = ek
	p.APNs = a
	return p, nil
}

var (
	appleID  = regexp.MustCompile(`^[A-Za-z0-9]{10}$`)
	bundleID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.-]{0,154}$`)
)

// inlineOrFile returns the inline variable's value, else the content of the file the other names; src is the
// variable the value came from. Setting both is an error.
func inlineOrFile(val func(string) string, readFile func(string) ([]byte, error), inline, file string) (value, src string, err error) {
	v, f := val(inline), val(file)
	switch {
	case v != "" && f != "":
		return "", "", fmt.Errorf("config: set only one of %s and %s", inline, file)
	case v != "":
		return v, inline, nil
	case f != "":
		b, err := readFile(f)
		if err != nil {
			return "", "", fmt.Errorf("config: %s: cannot read the file", file)
		}
		return strings.TrimSpace(string(b)), file, nil
	}
	return "", "", nil
}

// parsePKCS8 decodes a PEM private key; literal "\n" sequences (a key pasted into one .env line) are newlines.
func parsePKCS8(s string) (any, error) {
	s = strings.ReplaceAll(s, `\n`, "\n")
	block, _ := pem.Decode([]byte(s))
	if block == nil {
		return nil, errors.New("no PEM block")
	}
	return x509.ParsePKCS8PrivateKey(block.Bytes)
}

// AppLinkSettings describe the phone apps allowed to open this server's https links (Android App Links,
// iOS universal links). They are served at /.well-known/; unset means 404 there.
type AppLinkSettings struct {
	AndroidPackage      string   // APP_LINKS_ANDROID_PACKAGE
	AndroidFingerprints []string // APP_LINKS_ANDROID_SHA256_FINGERPRINTS, upper-case colon-separated
	IOSAppIDs           []string // APP_LINKS_IOS_APP_IDS, TEAMID.bundle.id
}

var iosAppID = regexp.MustCompile(`^[A-Za-z0-9]{10}\.[A-Za-z0-9][A-Za-z0-9.-]{0,154}$`)

// AppLinksFrom reads APP_LINKS_*.
func AppLinksFrom(get func(string) string) (AppLinkSettings, error) {
	a := AppLinkSettings{AndroidPackage: strings.TrimSpace(get("APP_LINKS_ANDROID_PACKAGE"))}
	if a.AndroidPackage == "" {
		a.AndroidPackage = DefaultMobileAppID
	}
	if !bundleID.MatchString(a.AndroidPackage) {
		return a, errors.New("config: APP_LINKS_ANDROID_PACKAGE: not a package name")
	}
	for _, f := range parseHostList(get("APP_LINKS_ANDROID_SHA256_FINGERPRINTS")) {
		b, err := hex.DecodeString(strings.ReplaceAll(f, ":", ""))
		if err != nil || len(b) != 32 || strings.Count(f, ":") != 31 {
			return a, errors.New("config: APP_LINKS_ANDROID_SHA256_FINGERPRINTS: each entry is 32 colon-separated hex bytes (keytool -list -v)")
		}
		a.AndroidFingerprints = append(a.AndroidFingerprints, strings.ToUpper(f))
	}
	for _, id := range parseHostList(get("APP_LINKS_IOS_APP_IDS")) {
		if !iosAppID.MatchString(id) {
			return a, errors.New("config: APP_LINKS_IOS_APP_IDS: each entry is TEAMID.bundle.id")
		}
		a.IOSAppIDs = append(a.IOSAppIDs, id)
	}
	return a, nil
}
