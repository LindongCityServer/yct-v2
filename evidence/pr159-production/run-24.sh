GZ=/tmp/yct-gzip.body
PLAIN=/tmp/yct-plain.body
URL='https://yct.shangxiaoguan.top/api/map/markers'
curl -sS --max-time 60 -H 'Accept-Encoding: gzip' -D /tmp/yct-gzip.headers -o "$GZ" "$URL"
grep -i -E '^HTTP/|content-encoding|cache-control|vary' /tmp/yct-gzip.headers
curl -sS --max-time 60 -H 'Accept-Encoding: identity' -o "$PLAIN" "$URL"
GZ_BYTES=$(stat -c %s "$GZ"); PLAIN_BYTES=$(stat -c %s "$PLAIN")
echo "gzip_bytes=$GZ_BYTES plain_bytes=$PLAIN_BYTES"
if [ "$GZ_BYTES" -ge $((PLAIN_BYTES * 9 / 10)) ]; then echo "FAIL: gzip 字节降幅不足 10%"; exit 1; fi
