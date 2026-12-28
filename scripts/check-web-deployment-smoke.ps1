[CmdletBinding(PositionalBinding = $false)]
param(
  [string]$Origin = "https://yct.shangxiaoguan.top",
  [string]$BasePath = "",
  [switch]$SkipLdpass,
  [switch]$Json
)

$ErrorActionPreference = "Stop"
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Normalize-YctBasePath {
  param([string]$Value)

  $trimmed = ([string]$Value).Trim().TrimEnd("/")
  if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed -eq "/") {
    return ""
  }
  if ($trimmed.StartsWith("/")) {
    return $trimmed
  }
  return "/$trimmed"
}

function Join-YctUrl {
  param(
    [Parameter(Mandatory = $true)][string]$OriginValue,
    [Parameter(Mandatory = $true)][string]$PathValue
  )

  $origin = $OriginValue.TrimEnd("/")
  $path = if ($PathValue.StartsWith("/")) { $PathValue } else { "/$PathValue" }
  return "$origin$path"
}

function Get-YctResponse {
  param(
    [Parameter(Mandatory = $true)][string]$Url,
    [switch]$AsHead
  )

  $headers = @{
    "Cache-Control" = "no-cache"
    "Pragma" = "no-cache"
  }

  if ($AsHead) {
    $rawHeaders = curl.exe -sS -D - -o NUL $Url -H "Cache-Control: no-cache" -H "Pragma: no-cache"
    return @($rawHeaders -split "`r?`n" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  }

  return Invoke-WebRequest -Uri $Url -UseBasicParsing -Headers $headers
}

function Read-YctServiceWorkerFirstLine {
  param([Parameter(Mandatory = $true)][string]$Url)

  $response = Get-YctResponse -Url $Url
  $content = [string]$response.Content
  return ($content -split "`r?`n", 2)[0]
}

function Find-YctHeaderValue {
  param(
    [AllowEmptyCollection()][string[]]$HeaderLines = @(),
    [Parameter(Mandatory = $true)][string]$HeaderName
  )

  $prefix = "${HeaderName}:"
  foreach ($line in $HeaderLines) {
    if ($line.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
      return $line.Substring($prefix.Length).Trim()
    }
  }

  return $null
}

function Get-YctStatusCode {
  param([AllowEmptyCollection()][string[]]$HeaderLines = @())

  foreach ($line in $HeaderLines) {
    if ($line -match '^HTTP/\S+\s+(\d{3})') {
      return [int]$Matches[1]
    }
  }

  return 0
}

$normalizedBasePath = Normalize-YctBasePath -Value $BasePath
$cacheBuster = Get-Date -Format "yyyyMMddHHmmss"
$healthUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/health?check=$cacheBuster"
$mapUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/map?check=$cacheBuster"
$markersUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/map/markers?check=$cacheBuster"
$serviceWorkerUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/sw.js?check=$cacheBuster"
$ldpassStartUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/auth/ldpass/start?check=$cacheBuster"
$robotsUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/robots.txt?check=$cacheBuster"
$sitemapUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/sitemap.xml?check=$cacheBuster"
$llmsUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/llms.txt?check=$cacheBuster"
$publicApiUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/v1/public?check=$cacheBuster"
$publicOpenApiUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/v1/public/openapi?check=$cacheBuster"
$publicMarkersUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/api/v1/public/map/markers?check=$cacheBuster"
$variantManifestPath = @(
  (Join-Path $PSScriptRoot "apps\web\lib\data\content-image-variants.json"),
  (Join-Path $PSScriptRoot "..\apps\web\lib\data\content-image-variants.json")
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $variantManifestPath) {
  throw "Content image variant manifest is missing (checked deployment root and repository layout)."
}
$variantManifest = Get-Content -LiteralPath $variantManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$variantSources = @($variantManifest.sources.PSObject.Properties)
if ($variantSources.Count -eq 0) {
  throw "Content image variant manifest contains no sources."
}
$variantSource = $variantSources[0]
$variantWidth = @("720", "768", "1440", "390") |
  Where-Object { $variantSource.Value.variants.PSObject.Properties.Name -contains $_ } |
  Select-Object -First 1
if (-not $variantWidth) {
  throw "Content image variant manifest has no expected width for $($variantSource.Name)."
}
$variantPath = [string]$variantSource.Value.variants.$variantWidth
$encodedVariantPath = (($variantPath -split "/") | ForEach-Object { [Uri]::EscapeDataString($_) }) -join "/"
$missingVariantPath = $variantPath -replace "[^/]+$", "__missing__.webp"
$encodedMissingVariantPath = (($missingVariantPath -split "/") | ForEach-Object { [Uri]::EscapeDataString($_) }) -join "/"
$variantUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath$encodedVariantPath"
$missingVariantUrl = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath$encodedMissingVariantPath"

$healthResponse = Get-YctResponse -Url $healthUrl
$healthJson = $healthResponse.Content | ConvertFrom-Json
$mapResponse = Get-YctResponse -Url $mapUrl
$markersResponse = Get-YctResponse -Url $markersUrl
$serviceWorkerFirstLine = Read-YctServiceWorkerFirstLine -Url $serviceWorkerUrl
$robotsResponse = Get-YctResponse -Url $robotsUrl
$sitemapResponse = Get-YctResponse -Url $sitemapUrl
$llmsResponse = Get-YctResponse -Url $llmsUrl
$publicApiResponse = Get-YctResponse -Url $publicApiUrl
$publicApiJson = $publicApiResponse.Content | ConvertFrom-Json
$publicOpenApiResponse = Get-YctResponse -Url $publicOpenApiUrl
$publicOpenApiJson = $publicOpenApiResponse.Content | ConvertFrom-Json
$publicMarkersResponse = Get-YctResponse -Url $publicMarkersUrl
$publicMarkersJson = $publicMarkersResponse.Content | ConvertFrom-Json
$variantHeaderLines = @(Get-YctResponse -Url $variantUrl -AsHead) | Where-Object { $_ -is [string] }
$variantStatus = Get-YctStatusCode -HeaderLines $variantHeaderLines
$variantCacheControl = [string](Find-YctHeaderValue -HeaderLines $variantHeaderLines -HeaderName "cache-control")
$variantExpires = [string](Find-YctHeaderValue -HeaderLines $variantHeaderLines -HeaderName "expires")
$missingVariantHeaderLines = @(Get-YctResponse -Url $missingVariantUrl -AsHead) | Where-Object { $_ -is [string] }
$missingVariantStatus = Get-YctStatusCode -HeaderLines $missingVariantHeaderLines
$missingVariantCacheControl = [string](Find-YctHeaderValue -HeaderLines $missingVariantHeaderLines -HeaderName "cache-control")

if ($variantStatus -ne 200) {
  throw "Content image variant did not return HTTP 200 (actual: $variantStatus; url: $variantUrl)."
}
if ($variantCacheControl -notmatch 'max-age=31536000' -or $variantCacheControl -notmatch 'immutable') {
  throw "Content image variant is missing immutable cache policy (actual: $variantCacheControl; url: $variantUrl)."
}
if ($variantExpires) {
  throw "Content image variant must not send Expires after removing expires 1y (actual: $variantExpires; url: $variantUrl)."
}
if ($missingVariantStatus -ne 404) {
  throw "Missing content image variant did not return HTTP 404 (actual: $missingVariantStatus; url: $missingVariantUrl)."
}
if ($missingVariantCacheControl -notmatch 'no-store') {
  throw "Missing content image variant is missing Cache-Control: no-store (actual: $missingVariantCacheControl; url: $missingVariantUrl)."
}
if ($missingVariantCacheControl -match 'max-age=31536000|immutable') {
  throw "Missing content image variant must not receive long cache policy (actual: $missingVariantCacheControl; url: $missingVariantUrl)."
}

# 校验 nginx alias 真正指向本次部署根：线上字节必须与 staging 里的同一份变体文件一致。
# 仅看 200/缓存头会假通过（alias 指到旧目录或返回 HTML 时也可能 200），因此比对 WebP 魔数与 SHA-256。
$stagedVariantRelative = $variantPath.TrimStart('/').Replace('/', '\')
$stagedVariantFile = Join-Path (Join-Path $PSScriptRoot "apps\web\public") $stagedVariantRelative
if (-not (Test-Path -LiteralPath $stagedVariantFile)) {
  throw "Staged content image variant is missing; cannot verify nginx alias root (expected: $stagedVariantFile)."
}
$stagedVariantHash = (Get-FileHash -LiteralPath $stagedVariantFile -Algorithm SHA256).Hash.ToLowerInvariant()
$tempVariantFile = [System.IO.Path]::GetTempFileName()
try {
  & curl.exe -sS --max-time 30 -o $tempVariantFile $variantUrl
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to download content image variant for alias root verification (curl exit $LASTEXITCODE; url: $variantUrl)."
  }
  $remoteVariantBytes = [System.IO.File]::ReadAllBytes($tempVariantFile)
  if ($remoteVariantBytes.Length -lt 12 -or
    [System.Text.Encoding]::ASCII.GetString($remoteVariantBytes, 0, 4) -ne 'RIFF' -or
    [System.Text.Encoding]::ASCII.GetString($remoteVariantBytes, 8, 4) -ne 'WEBP') {
    throw "Content image variant is not a valid WebP; nginx alias likely points to the wrong deploy root (url: $variantUrl)."
  }
  $remoteVariantHash = (Get-FileHash -LiteralPath $tempVariantFile -Algorithm SHA256).Hash.ToLowerInvariant()
} finally {
  Remove-Item -LiteralPath $tempVariantFile -Force -ErrorAction SilentlyContinue
}
if ($remoteVariantHash -ne $stagedVariantHash) {
  throw "Content image variant bytes do not match the staged file; nginx alias likely points to the wrong deploy root (url: $variantUrl; staged: $stagedVariantHash; remote: $remoteVariantHash)."
}

if ($robotsResponse.Content -notmatch '/api/v1/public') {
  throw "robots.txt does not advertise the versioned public API allow rule."
}
$robotsHost = ([regex]::Match([string]$robotsResponse.Content, '(?m)^Host:\s*(.+)$')).Groups[1].Value.Trim()
$robotsSitemap = ([regex]::Match([string]$robotsResponse.Content, '(?m)^Sitemap:\s*(.+)$')).Groups[1].Value.Trim()
$expectedRobotsHost = $Origin.TrimEnd('/')
$expectedRobotsSitemap = Join-YctUrl -OriginValue $Origin -PathValue "$normalizedBasePath/sitemap.xml"
if ($robotsHost -ne $expectedRobotsHost) {
  throw "robots.txt Host does not match the checked public origin (actual: $robotsHost; expected: $expectedRobotsHost)."
}
if ($robotsSitemap -ne $expectedRobotsSitemap) {
  throw "robots.txt Sitemap does not match the checked public origin and base path (actual: $robotsSitemap; expected: $expectedRobotsSitemap)."
}
if ($sitemapResponse.Content -notmatch '<(?:urlset|sitemapindex)(?:\s|>)') {
  throw "sitemap.xml did not return a sitemap document."
}
if ($llmsResponse.Content -notmatch '/api/v1/public/openapi') {
  throw "llms.txt does not link to the public OpenAPI document."
}
if ([string]$publicApiJson.meta.apiVersion -ne 'v1') {
  throw "Public API catalog did not return apiVersion v1."
}
if ([string]$publicOpenApiJson.openapi -notmatch '^3\.1(?:\.|$)') {
  throw "Public OpenAPI document did not return an OpenAPI 3.1 version."
}
if ([int]$publicMarkersResponse.StatusCode -ne 200) {
  throw "Public map markers did not return HTTP 200 (actual: $($publicMarkersResponse.StatusCode))."
}
if ([string]$publicMarkersJson.meta.apiVersion -ne 'v1') {
  throw "Public map markers did not return apiVersion v1."
}

$publicCanonicalUrl = [string]$publicApiJson.meta.canonicalUrl
$publicDocumentationUrl = [string]$publicApiJson.data.documentationUrl
foreach ($candidateUrl in @($publicCanonicalUrl, $publicDocumentationUrl)) {
  $candidateUri = $null
  if (-not [Uri]::TryCreate($candidateUrl, [UriKind]::Absolute, [ref]$candidateUri)) {
    throw "Public API returned a non-absolute canonical URL: $candidateUrl"
  }
  if ($candidateUri.Host -in @('localhost', '127.0.0.1', '0.0.0.0', '::1')) {
    throw "Public API returned a local canonical URL: $candidateUrl"
  }
}

$originUri = [Uri]($Origin.TrimEnd('/'))
$isLoopbackOrigin = [System.Net.IPAddress]::Loopback.ToString() -eq $originUri.Host -or
  $originUri.Host -eq 'localhost' -or
  $originUri.Host -eq '::1'
if (-not $isLoopbackOrigin -and $publicCanonicalUrl -notlike "$($Origin.TrimEnd('/'))$normalizedBasePath/api/v1/public*") {
  throw "Public API canonical URL does not match the checked public origin and base path: $publicCanonicalUrl"
}

$publicCorsHeader = [string]$publicApiResponse.Headers['Access-Control-Allow-Origin']
if ($publicCorsHeader -ne '*') {
  throw "Public API did not return Access-Control-Allow-Origin: * (actual: $publicCorsHeader)"
}
$publicCacheHeader = [string]$publicApiResponse.Headers['Cache-Control']
if ($publicCacheHeader -notmatch 'public') {
  throw "Public API did not return a public cache policy (actual: $publicCacheHeader)"
}
$publicRobotsHeader = [string]$publicApiResponse.Headers['X-Robots-Tag']
if ($publicRobotsHeader -notmatch 'noindex') {
  throw "Public API did not return X-Robots-Tag: noindex (actual: $publicRobotsHeader)"
}

$result = [ordered]@{
  origin = $Origin.TrimEnd("/")
  basePath = if ($normalizedBasePath) { $normalizedBasePath } else { "/" }
  checkedAt = (Get-Date).ToString("o")
  health = [ordered]@{
    url = $healthUrl
    statusCode = [int]$healthResponse.StatusCode
    buildId = [string]$healthJson.buildId
    basePath = [string]$healthJson.basePath
  }
  map = [ordered]@{
    url = $mapUrl
    statusCode = [int]$mapResponse.StatusCode
  }
  markers = [ordered]@{
    url = $markersUrl
    statusCode = [int]$markersResponse.StatusCode
  }
  aiAccess = [ordered]@{
    robots = [ordered]@{
      url = $robotsUrl
      statusCode = [int]$robotsResponse.StatusCode
      host = $robotsHost
      sitemap = $robotsSitemap
    }
    sitemap = [ordered]@{
      url = $sitemapUrl
      statusCode = [int]$sitemapResponse.StatusCode
    }
    llms = [ordered]@{
      url = $llmsUrl
      statusCode = [int]$llmsResponse.StatusCode
      hasOpenApiLink = $llmsResponse.Content -match '/api/v1/public/openapi'
    }
    publicApi = [ordered]@{
      url = $publicApiUrl
      statusCode = [int]$publicApiResponse.StatusCode
      apiVersion = [string]$publicApiJson.meta.apiVersion
      canonicalUrl = $publicCanonicalUrl
      cors = $publicCorsHeader
      cacheControl = $publicCacheHeader
      robots = $publicRobotsHeader
    }
    openApi = [ordered]@{
      url = $publicOpenApiUrl
      statusCode = [int]$publicOpenApiResponse.StatusCode
      version = [string]$publicOpenApiJson.openapi
    }
    publicMapMarkers = [ordered]@{
      url = $publicMarkersUrl
      statusCode = [int]$publicMarkersResponse.StatusCode
      sourceStatus = [string]$publicMarkersJson.meta.sourceStatus
      asOf = [string]$publicMarkersJson.meta.asOf
      markerCount = @($publicMarkersJson.data.markers).Count
    }
  }
  serviceWorker = [ordered]@{
    url = $serviceWorkerUrl
    firstLine = $serviceWorkerFirstLine
  }
  contentVariants = [ordered]@{
    url = $variantUrl
    statusCode = $variantStatus
    cacheControl = $variantCacheControl
    expires = $variantExpires
    missingUrl = $missingVariantUrl
    missingStatusCode = $missingVariantStatus
    missingCacheControl = $missingVariantCacheControl
  }
}

if (-not $SkipLdpass) {
  $ldpassHeaders = @(Get-YctResponse -Url $ldpassStartUrl -AsHead) | Where-Object { $_ -is [string] }
  $result.ldpass = [ordered]@{
    url = $ldpassStartUrl
    location = Find-YctHeaderValue -HeaderLines $ldpassHeaders -HeaderName "location"
    stateCookie = Find-YctHeaderValue -HeaderLines $ldpassHeaders -HeaderName "set-cookie"
    hasReturnOriginCookie = ($ldpassHeaders | Where-Object { $_ -match '^set-cookie:\s*yct\.ldpass_return_origin=' }).Count -gt 0
  }
}

if ($Json) {
  $result | ConvertTo-Json -Depth 6
  return
}

Write-Output 'YCT deployment smoke check'
Write-Output ("Origin: {0}" -f [string]$result.origin)
Write-Output ("BasePath: {0}" -f [string]$result.basePath)
Write-Output (
  "Health: {0} buildId={1} basePath={2}" -f
  [string]$result.health.statusCode,
  [string]$result.health.buildId,
  [string]$result.health.basePath
)
Write-Output ("Map: {0}" -f [string]$result.map.statusCode)
Write-Output ("Markers: {0}" -f [string]$result.markers.statusCode)
Write-Output ("Content variant: {0} cache-control={1}" -f [string]$result.contentVariants.statusCode, [string]$result.contentVariants.cacheControl)
Write-Output ("Missing content variant: {0} cache-control={1}" -f [string]$result.contentVariants.missingStatusCode, [string]$result.contentVariants.missingCacheControl)
Write-Output (
  "AI access: robots={0} host={1} sitemap={2} llms={3} publicApi={4} openApi={5} markers={6} canonical={7}" -f
  [string]$result.aiAccess.robots.statusCode,
  [string]$result.aiAccess.robots.host,
  [string]$result.aiAccess.sitemap.statusCode,
  [string]$result.aiAccess.llms.statusCode,
  [string]$result.aiAccess.publicApi.statusCode,
  [string]$result.aiAccess.openApi.statusCode,
  [string]$result.aiAccess.publicMapMarkers.statusCode,
  [string]$result.aiAccess.publicApi.canonicalUrl
)
Write-Output ("SW: {0}" -f [string]$result.serviceWorker.firstLine)

if (-not $SkipLdpass) {
  Write-Output ("Ldpass redirect: {0}" -f [string]$result.ldpass.location)
  Write-Output ("Ldpass has return-origin cookie: {0}" -f [string]$result.ldpass.hasReturnOriginCookie)
}
