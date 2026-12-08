$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$tmp = Join-Path $env:TEMP ("cuadro-gh-pages-" + [guid]::NewGuid().ToString("N"))

try {
  New-Item -ItemType Directory -Force -Path $tmp | Out-Null
  Copy-Item "$root\web\*" $tmp -Recurse -Force
  Remove-Item "$tmp\editor.html", "$tmp\compilar-target.html" -ErrorAction SilentlyContinue
  New-Item -ItemType File -Force -Path "$tmp\.nojekyll" | Out-Null

  Set-Location $tmp
  git init -b gh-pages | Out-Null
  $name = (git -C $root config user.name)
  $email = (git -C $root config user.email)
  $remote = (git -C $root remote get-url origin)
  git config user.name $name
  git config user.email $email
  git add .
  git commit -m "Deploy WebAR to GitHub Pages" | Out-Null
  git push --force $remote gh-pages
} finally {
  Set-Location $root
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
