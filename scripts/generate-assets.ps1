$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$images = Join-Path $root 'images'
New-Item -ItemType Directory -Force -Path $images | Out-Null

# Palette: a white tile carrying a brand-gradient disc with a white Tee.
$tileTop = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
$tileBottom = [System.Drawing.Color]::FromArgb(255, 237, 244, 251)
$tileBorder = [System.Drawing.Color]::FromArgb(255, 219, 230, 241)
$discTop = [System.Drawing.Color]::FromArgb(255, 69, 176, 245)
$discBottom = [System.Drawing.Color]::FromArgb(255, 33, 191, 176)
$markWhite = [System.Drawing.Color]::FromArgb(255, 255, 255, 255)
$eyeNavy = [System.Drawing.Color]::FromArgb(255, 18, 50, 76)

function New-RoundedPath {
    param(
        [float]$X,
        [float]$Y,
        [float]$Width,
        [float]$Height,
        [float]$Radius
    )

    $path = New-Object -TypeName System.Drawing.Drawing2D.GraphicsPath
    $diameter = $Radius * 2
    $path.AddArc($X, $Y, $diameter, $diameter, 180, 90)
    $path.AddArc($X + $Width - $diameter, $Y, $diameter, $diameter, 270, 90)
    $path.AddArc(
        $X + $Width - $diameter,
        $Y + $Height - $diameter,
        $diameter,
        $diameter,
        0,
        90
    )
    $path.AddArc($X, $Y + $Height - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    return $path
}

function New-DDNetXBitmap {
    param(
        [int]$Size,
        [switch]$Transparent
    )

    $bitmap = New-Object -TypeName System.Drawing.Bitmap -ArgumentList @(
        $Size,
        $Size,
        [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
    )
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

    $graphics.Clear([System.Drawing.Color]::Transparent)

    if (-not $Transparent) {
        $inset = [single]($Size * 0.03)
        $background = New-RoundedPath $inset $inset ($Size - $inset * 2) ($Size - $inset * 2) ([single]($Size * 0.235))

        $bounds = New-Object -TypeName System.Drawing.Rectangle -ArgumentList @(0, 0, $Size, $Size)
        $tileBrush = New-Object -TypeName System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList @(
            $bounds,
            $tileTop,
            $tileBottom,
            [single]90
        )
        $graphics.FillPath($tileBrush, $background)
        $tileBrush.Dispose()

        # Hairline edge: without it a white tile disappears on a light taskbar.
        $borderPen = New-Object -TypeName System.Drawing.Pen -ArgumentList @(
            $tileBorder,
            [single]([Math]::Max(1, $Size * 0.006))
        )
        $graphics.DrawPath($borderPen, $background)
        $borderPen.Dispose()

        $background.Dispose()
    }

    $centerX = [single]($Size / 2)

    # The mark sits on its own brand-gradient disc, so the icon keeps its
    # colour identity on the white tile and on the tile-less tray alike.
    $discRadius = [single]($Size * 0.360)
    $discCenterY = [single]($Size * 0.480)
    $discBounds = New-Object -TypeName System.Drawing.RectangleF -ArgumentList @(
        [single]0,
        [single]($discCenterY - $discRadius),
        [single]$Size,
        [single]($discRadius * 2)
    )
    $discBrush = New-Object -TypeName System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList @(
        $discBounds,
        $discTop,
        $discBottom,
        [single]90
    )
    $graphics.FillEllipse(
        $discBrush,
        $centerX - $discRadius,
        $discCenterY - $discRadius,
        $discRadius * 2,
        $discRadius * 2
    )
    $discBrush.Dispose()

    # White Tee on the disc: round body, two feet, two eyes.
    $bodyRadius = [single]($Size * 0.185)
    $bodyCenterY = [single]($Size * 0.480)
    $footWidth = [single]($Size * 0.135)
    $footHeight = [single]($Size * 0.091)
    $footY = [single]($bodyCenterY + $bodyRadius * 0.58)
    $footOffset = [single]($Size * 0.099)

    $markBrush = New-Object -TypeName System.Drawing.SolidBrush -ArgumentList @($markWhite)
    $graphics.FillEllipse(
        $markBrush,
        $centerX - $bodyRadius,
        $bodyCenterY - $bodyRadius,
        $bodyRadius * 2,
        $bodyRadius * 2
    )
    foreach ($side in @(-1, 1)) {
        $graphics.TranslateTransform(
            [single]($centerX + $side * $footOffset),
            [single]($footY + $footHeight / 2)
        )
        $graphics.RotateTransform([single]($side * 18))
        $graphics.FillEllipse(
            $markBrush,
            [single](-$footWidth / 2),
            [single](-$footHeight / 2),
            $footWidth,
            $footHeight
        )
        $graphics.ResetTransform()
    }
    $markBrush.Dispose()

    $eyeBrush = New-Object -TypeName System.Drawing.SolidBrush -ArgumentList @($eyeNavy)
    $eyeRadius = [single]($bodyRadius * 0.165)
    $eyeOffset = [single]($bodyRadius * 0.330)
    $eyeCenterY = [single]($bodyCenterY - $bodyRadius * 0.140)
    $graphics.FillEllipse(
        $eyeBrush,
        $centerX - $eyeOffset - $eyeRadius,
        $eyeCenterY - $eyeRadius,
        $eyeRadius * 2,
        $eyeRadius * 2
    )
    $graphics.FillEllipse(
        $eyeBrush,
        $centerX + $eyeOffset - $eyeRadius,
        $eyeCenterY - $eyeRadius,
        $eyeRadius * 2,
        $eyeRadius * 2
    )
    $eyeBrush.Dispose()

    $graphics.Dispose()

    return $bitmap
}

function Save-Png {
    param(
        [System.Drawing.Bitmap]$Bitmap,
        [string]$Path
    )

    $Bitmap.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png)
}

function Write-Ico {
    param(
        [array]$Frames,
        [string]$Path
    )

    $output = [System.IO.File]::Create($Path)
    $writer = New-Object -TypeName System.IO.BinaryWriter -ArgumentList @($output)
    $writer.Write([UInt16]0)
    $writer.Write([UInt16]1)
    $writer.Write([UInt16]$Frames.Count)

    $offset = 6 + (16 * $Frames.Count)
    foreach ($frame in $Frames) {
        $size = [int]$frame[0]
        $bytes = [byte[]]$frame[1]
        $dimension = if ($size -ge 256) { 0 } else { $size }
        $writer.Write([byte]$dimension)
        $writer.Write([byte]$dimension)
        $writer.Write([byte]0)
        $writer.Write([byte]0)
        $writer.Write([UInt16]1)
        $writer.Write([UInt16]32)
        $writer.Write([UInt32]$bytes.Length)
        $writer.Write([UInt32]$offset)
        $offset += $bytes.Length
    }

    foreach ($frame in $Frames) {
        $writer.Write([byte[]]$frame[1])
    }

    $writer.Dispose()
    $output.Dispose()
}

function New-Ico {
    param(
        [int[]]$Sizes,
        [string]$Path
    )

    $frames = @()
    foreach ($size in $Sizes) {
        $bitmap = New-DDNetXBitmap $size
        $stream = New-Object -TypeName System.IO.MemoryStream
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        $frames += ,@($size, $stream.ToArray())
        $stream.Dispose()
        $bitmap.Dispose()
    }

    Write-Ico $frames $Path
}

# The window and file icon must be exactly the source artwork, so every frame
# is a plain downscale of icon.png - nothing is drawn on top of it.
function New-IcoFromPng {
    param(
        [string]$SourcePng,
        [int[]]$Sizes,
        [string]$Path
    )

    $source = [System.Drawing.Image]::FromFile($SourcePng)
    $frames = @()
    foreach ($size in $Sizes) {
        $bitmap = New-Object -TypeName System.Drawing.Bitmap -ArgumentList @(
            $size,
            $size,
            [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
        )
        $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
        $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $graphics.Clear([System.Drawing.Color]::Transparent)
        $graphics.DrawImage($source, 0, 0, $size, $size)
        $graphics.Dispose()

        $stream = New-Object -TypeName System.IO.MemoryStream
        $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
        $frames += ,@($size, $stream.ToArray())
        $stream.Dispose()
        $bitmap.Dispose()
    }
    $source.Dispose()

    Write-Ico $frames $Path
}

$iconSizes = @(16, 24, 32, 48, 64, 128, 256)

$icon512 = New-DDNetXBitmap 512
Save-Png $icon512 (Join-Path $images 'icon.png')
$icon512.Dispose()

$tray64 = New-DDNetXBitmap 64 -Transparent
Save-Png $tray64 (Join-Path $images 'tray-icon.png')
$tray64.Dispose()

$tray32 = New-DDNetXBitmap 32 -Transparent
Save-Png $tray32 (Join-Path $images 'tray-icon-32.png')
$tray32.Dispose()

New-IcoFromPng (Join-Path $images 'icon.png') $iconSizes (Join-Path $images 'icon.ico')
New-Ico @(16, 24, 32, 48, 64) (Join-Path $images 'tray-icon.ico')

Write-Host 'Generated DDNetX icon assets.'
