ORIGIN=https://yct.shangxiaoguan.top
command -v node >/dev/null 2>&1 || { echo "FAIL: node not found"; exit 1; }
check_yct_redirect() {
  EXPECTED_ORIGIN="$ORIGIN" node -e '
const location = process.argv[1];
const expected = process.env.EXPECTED_ORIGIN;
if (!location) { console.error("FAIL: no Location header"); process.exit(1); }
const login = new URL(location);
const redirectUri = login.searchParams.get("redirect_uri");
console.log("login_host=" + login.host);
console.log("redirect_uri=" + redirectUri);
if (!redirectUri) { console.error("FAIL: missing redirect_uri"); process.exit(1); }
const callback = new URL(redirectUri);
if (callback.protocol !== "https:") { console.error("FAIL: redirect_uri is not https"); process.exit(1); }
const expectedUrl = new URL(expected);
if (callback.origin !== expectedUrl.origin || callback.pathname !== "/auth/ldpass/callback") { console.error("FAIL: redirect_uri is not the public callback"); process.exit(1); }
if (/:3300|127\.0\.0\.1|localhost/i.test(redirectUri)) { console.error("FAIL: redirect_uri contains an internal host/port"); process.exit(1); }
console.log("PASS: redirect_uri=" + callback.origin + callback.pathname);
' "$1"
}
BAD_LOCATION='https://ldpass.example/login?redirect_uri=http%3A%2F%2Fyct.shangxiaoguan.top%2Fauth%2Fldpass%2Fcallback'
echo "[selftest] expect a FAIL line below:"
if SELFTEST_OUT=$(check_yct_redirect "$BAD_LOCATION" 2>&1); then
  echo "SELFTEST FAIL: http:// redirect_uri was accepted"; exit 1
fi
printf '%s\n' "$SELFTEST_OUT"
printf '%s' "$SELFTEST_OUT" | grep -q 'redirect_uri is not https' || { echo "SELFTEST FAIL: did not reach https rejection"; exit 1; }
echo "SELFTEST PASS: http:// redirect_uri rejected (non-zero)"

LOCATION=$(curl -sS --max-time 30 -D - -o /dev/null "$ORIGIN/api/auth/ldpass/start" | awk '/^[Ll]ocation:/{sub(/^[^:]+:[[:space:]]*/,""); sub(/\r$/,""); print; exit}')
echo "location=$LOCATION"
if ! check_yct_redirect "$LOCATION"; then echo "FAIL: redirect_uri validation failed"; exit 1; fi

COOKIE_LINE=$(curl -sS --max-time 30 -D - -o /dev/null "$ORIGIN/api/auth/ldpass/start" | grep -i '^set-cookie: yct\.ldpass_state=' || true)
printf '%s\n' "$COOKIE_LINE"
if ! printf '%s' "$COOKIE_LINE" | grep -qi 'Secure'; then echo "FAIL: yct.ldpass_state missing Secure; X-Forwarded-Proto may be lost"; exit 1; fi
if ! printf '%s' "$COOKIE_LINE" | grep -qi 'HttpOnly'; then echo "FAIL: yct.ldpass_state missing HttpOnly"; exit 1; fi
echo "PASS: OAuth redirect_uri and Set-Cookie checks"
