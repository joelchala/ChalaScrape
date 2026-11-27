# Empaqueta la extensión en dist/ChalaScrape-<version>.zip (Chrome/Edge) y dist/ChalaScrape-<version>-firefox.zip (Firefox AMO).
# Uso (desde la raíz del repo): powershell -ExecutionPolicy Bypass -File scripts\pack.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$version = (Get-Content (Join-Path $root 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
# Solo lo que necesita la extensión: server/, test/, store/, scripts/ y .claude/ quedan fuera.
$files = @('manifest.json', 'background.js', '_locales', 'icons', 'content', 'sidepanel', 'lib', 'THIRD_PARTY_NOTICES.md')

# Lee el interruptor maestro desde sidepanel/config.js como única fuente de verdad.
$configRaw = Get-Content (Join-Path $root 'sidepanel/config.js') -Raw -Encoding UTF8
$monMatch = [regex]::Match($configRaw, 'export\s+const\s+MONETIZATION_ENABLED\s*=\s*(true|false)\s*;')
if (-not $monMatch.Success) { throw 'No se pudo leer MONETIZATION_ENABLED en sidepanel/config.js' }
$monetizationEnabled = $monMatch.Groups[1].Value -eq 'true'

New-Item -ItemType Directory -Force $dist | Out-Null

# tar.exe de Windows (bsdtar) escribe rutas con "/" como exigen las tiendas; Compress-Archive de PS 5.1 usa "\".
# Ruta fija: el tar de Git no sabe crear .zip y puede ir antes en el PATH.
$tar = Join-Path $env:SystemRoot 'System32/tar.exe'
$stage = Join-Path $dist 'pack-tmp'
$zip = Join-Path $dist "ChalaScrape-$version.zip"
$firefoxZip = Join-Path $dist "ChalaScrape-$version-firefox.zip"

try {
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force $stage | Out-Null
  foreach ($f in $files) {
    Copy-Item (Join-Path $root $f) (Join-Path $stage $f) -Recurse -Force
  }

  # Neutraliza DEV_KEY en la copia de empaquetado para que nunca viaje a las tiendas.
  $licensePath = Join-Path $stage 'sidepanel/license.js'
  $licenseRaw = Get-Content $licensePath -Raw -Encoding UTF8
  $licensePatched = [regex]::Replace($licenseRaw, "const\s+DEV_KEY\s*=\s*'[^']*';", "const DEV_KEY = '';")
  if ($licensePatched -eq $licenseRaw -or $licensePatched.Contains('CHALA-DEV-2026')) {
    throw 'No se pudo neutralizar DEV_KEY en sidepanel/license.js al empaquetar'
  }
  if (-not $monetizationEnabled) {
    $licensePatched = [regex]::Replace($licensePatched, "const\s+SERVER\s*=\s*'[^']*';", "const SERVER = '';")
    if ($licensePatched.Contains('scrape.chaladev.site') -or $licensePatched.Contains('chalascrape.vercel.app')) {
      throw 'La URL del servidor de licencias aún aparece en sidepanel/license.js con monetización apagada'
    }
  }
  [System.IO.File]::WriteAllText($licensePath, $licensePatched, [System.Text.UTF8Encoding]::new($false))

  Remove-Item $zip -ErrorAction SilentlyContinue
  & $tar -a -c -f $zip -C $stage @files
  if ($LASTEXITCODE -ne 0) { throw 'tar falló al crear el zip' }

  # Firefox AMO: transformar dinámicamente manifest.json sin duplicar código fuente.
  $manifestRaw = Get-Content (Join-Path $stage 'manifest.json') -Raw -Encoding UTF8
  $manifest = $manifestRaw | ConvertFrom-Json
  $ffPerms = @($manifest.permissions | Where-Object { $_ -ne 'sidePanel' })

  $dataCollection = [ordered]@{
    required = @('none')
  }
  if ($monetizationEnabled) {
    $dataCollection['optional'] = @('authenticationInfo')
  }

  $ffManifest = [ordered]@{
    manifest_version = $manifest.manifest_version
    name             = $manifest.name
    short_name       = $manifest.short_name
    description      = $manifest.description
    version          = $manifest.version
    default_locale   = $manifest.default_locale
    icons            = $manifest.icons
    action           = $manifest.action
    background       = [ordered]@{
      scripts = @('background.js')
    }
    sidebar_action   = [ordered]@{
      default_panel = $manifest.side_panel.default_path
      default_title = '__MSG_extName__'
      default_icon  = $manifest.icons
    }
    permissions      = $ffPerms
    browser_specific_settings = [ordered]@{
      gecko = [ordered]@{
        id                        = 'chalascrape@chaladev.site'
        strict_min_version        = '140.0'
        data_collection_permissions = $dataCollection
      }
    }
  }

  $ffJson = ($ffManifest | ConvertTo-Json -Depth 10) + "`n"
  [System.IO.File]::WriteAllText((Join-Path $stage 'manifest.json'), $ffJson, [System.Text.UTF8Encoding]::new($false))

  if (Get-Command web-ext -ErrorAction SilentlyContinue) {
    & web-ext lint --source-dir $stage
    if ($LASTEXITCODE -ne 0) { throw 'web-ext lint reportó errores en el paquete de Firefox' }
  } else {
    Write-Host 'Aviso: web-ext no está instalado; se omite web-ext lint.'
  }

  Remove-Item $firefoxZip -ErrorAction SilentlyContinue
  & $tar -a -c -f $firefoxZip -C $stage @files
  if ($LASTEXITCODE -ne 0) { throw 'tar falló al crear el zip de Firefox' }
} finally {
  Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
}

Get-Item $zip, $firefoxZip | Select-Object Name, Length
