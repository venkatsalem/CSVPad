# Generates icon.png (512px master) and build/tmp-<size>.png resizes.
# Design: green gradient rounded square with a white table (header bar + 3x3 cells).
# Run: pwsh build/make-icon.ps1   then: npm run icon
Add-Type -AssemblyName System.Drawing

$root = Split-Path $PSScriptRoot -Parent

function New-RoundRect([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $p = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  $p
}

$bmp = [System.Drawing.Bitmap]::new(512, 512)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.Clear([System.Drawing.Color]::Transparent)

$green1 = [System.Drawing.ColorTranslator]::FromHtml('#3ddc97')
$green2 = [System.Drawing.ColorTranslator]::FromHtml('#059669')
$grad = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
  [System.Drawing.Point]::new(24, 24), [System.Drawing.Point]::new(488, 488), $green1, $green2)
$g.FillPath($grad, (New-RoundRect 24 24 464 464 100))

$white = [System.Drawing.Brushes]::White
$tx = 116.0; $ty = 132.0; $tw = 280.0; $th = 248.0; $gap = 20.0; $headH = 54.0
$g.FillPath($white, (New-RoundRect $tx $ty $tw $headH 16))
$colW = ($tw - 2 * $gap) / 3
$rowH = ($th - $headH - 3 * $gap) / 3
for ($r = 0; $r -lt 3; $r++) {
  for ($c = 0; $c -lt 3; $c++) {
    $x = $tx + $c * ($colW + $gap)
    $y = $ty + $headH + $gap + $r * ($rowH + $gap)
    $g.FillPath($white, (New-RoundRect $x $y $colW $rowH 10))
  }
}
$g.Dispose()
$bmp.Save((Join-Path $root 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)

foreach ($s in 256, 128, 64, 48, 32, 16) {
  $small = [System.Drawing.Bitmap]::new($s, $s)
  $sg = [System.Drawing.Graphics]::FromImage($small)
  $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $sg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $sg.DrawImage($bmp, 0, 0, $s, $s)
  $sg.Dispose()
  $small.Save((Join-Path $PSScriptRoot "tmp-$s.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $small.Dispose()
}
$bmp.Dispose()
Write-Host 'Wrote icon.png and build/tmp-{256,128,64,48,32,16}.png'
