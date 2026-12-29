[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = [System.IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$refreshScript = Join-Path $PSScriptRoot 'update-bundled.ps1'
$bundledSource = Join-Path $repoRoot 'src\MarkingCalendar.App\Resources\bundled-source.json'
$workRoot = [System.IO.Path]::GetFullPath((Join-Path $repoRoot 'build\.work'))
$testRoot = Join-Path $workRoot ('bundled-test-' + [guid]::NewGuid().ToString('N'))

try {
    $publicRoot = Join-Path $testRoot 'data'
    $historyRoot = Join-Path $publicRoot 'history'
    $outputRoot = Join-Path $testRoot 'output'
    New-Item -ItemType Directory -Path $historyRoot, $outputRoot -Force | Out-Null

    $smallPayload = Join-Path $testRoot 'small.json'
    [System.IO.File]::WriteAllText(
        $smallPayload,
        '{"data":{"items":[{"date_start":"01.09.2026","tg_name":"Тест","event":"Тип","stage":"Старт"}]}}',
        [System.Text.UTF8Encoding]::new($false))

    $rejected = $false
    try {
        & $refreshScript -SourcePath $smallPayload -ValidateOnly
    }
    catch {
        $rejected = $_.Exception.Message -match '100'
    }
    if (-not $rejected) {
        throw 'Проверка должна отклонять снимок, содержащий менее 100 событий.'
    }

    & $refreshScript -SourcePath $bundledSource -ValidateOnly

    $items = @(1..100 | ForEach-Object {
        @{ date_start = '01.09.2026'; tg_name = "Группа $_"; event = 'Тип'; stage = 'Старт' }
    })
    $sourcePayload = @{ data = @{ items = $items + $items[0] + @{ date_start = ''; date_end = '' } } } | ConvertTo-Json -Depth 5
    $local = @{
        SourcePath = Join-Path $testRoot 'source.json'
        DestinationPath = Join-Path $outputRoot 'local.json'
        MetadataPath = Join-Path $outputRoot 'local-metadata.json'
        GroupsDestinationPath = Join-Path $outputRoot 'local-groups.json'
    }
    [System.IO.File]::WriteAllText($local.SourcePath, $sourcePayload)
    & $refreshScript @local
    $verified = Get-Content -Raw -LiteralPath $local.MetadataPath | ConvertFrom-Json
    if ($verified.itemCount -ne 100) { throw 'Дубль и строка без дат попали в число событий.' }
    $original = [System.IO.File]::ReadAllText($local.DestinationPath)
    foreach ($case in 'invalid-date', 'write-failure') {
        $blocked = $null
        if ($case -eq 'invalid-date') {
            [System.IO.File]::WriteAllText($local.SourcePath, $sourcePayload.Replace('01.09.2026', '31.02.2026'))
        }
        else {
            [System.IO.File]::WriteAllText($local.SourcePath, $sourcePayload.Replace('Старт', 'Изменено'))
            $blocked = [System.IO.File]::Open($local.MetadataPath, 'Open', 'Read', 'None')
        }
        $rejected = $false
        try { & $refreshScript @local }
        catch { $rejected = $true }
        finally { if ($blocked) { $blocked.Dispose() } }
        if (-not $rejected -or [System.IO.File]::ReadAllText($local.DestinationPath) -cne $original) {
            throw "Ошибочный комплект заменил исправный снимок: $case"
        }
    }
    [System.IO.File]::WriteAllText((Join-Path $publicRoot 'source.json'), $sourcePayload, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText((Join-Path $historyRoot 'changes.json'), '{"batches":[]}', [System.Text.UTF8Encoding]::new($false))
    Copy-Item -LiteralPath (Join-Path $repoRoot 'assets\groups\groups.json') -Destination (Join-Path $publicRoot 'groups.json')
    $productsPayload = [System.IO.File]::ReadAllText(
        (Join-Path $repoRoot 'src\MarkingCalendar.App\Resources\bundled-products.json'),
        [System.Text.Encoding]::UTF8)
    [System.IO.File]::WriteAllText((Join-Path $publicRoot 'products.json'), $productsPayload, [System.Text.UTF8Encoding]::new($false))
    $generatedAt = [DateTimeOffset]'2026-09-01T09:00:00.6823185Z'
    $manifest = [ordered]@{
        schemaVersion = 1
        generatedAt = $generatedAt.ToString('o')
        snapshotId = $verified.snapshotId
        eventCount = 100
        batchCount = 0
        groupsUrl = 'groups.json'
        files = [ordered]@{
            source = 'source.json'
            history = 'history/changes.json'
        }
    } | ConvertTo-Json -Depth 4
    [System.IO.File]::WriteAllText((Join-Path $publicRoot 'manifest.json'), $manifest, [System.Text.UTF8Encoding]::new($false))

    $destination = Join-Path $outputRoot 'bundled-source.json'
    $metadata = Join-Path $outputRoot 'bundled-metadata.json'
    $history = Join-Path $outputRoot 'bundled-history.json'
    $groups = Join-Path $outputRoot 'bundled-groups.json'
    $products = Join-Path $outputRoot 'bundled-products.json'
    & $refreshScript `
        -FromPublic `
        -PublicDataPath $publicRoot `
        -ReferenceTime $generatedAt.AddDays(7) `
        -DestinationPath $destination `
        -MetadataPath $metadata `
        -HistoryDestinationPath $history `
        -GroupsDestinationPath $groups `
        -ProductsDestinationPath $products

    if (-not (Test-Path -LiteralPath $destination) -or -not (Test-Path -LiteralPath $history) -or -not (Test-Path -LiteralPath $groups)) {
        throw 'Режим -FromPublic не записал снимок, историю и карту групп.'
    }
    if ([System.IO.File]::ReadAllText($groups, [System.Text.Encoding]::UTF8) -ne [System.IO.File]::ReadAllText((Join-Path $publicRoot 'groups.json'), [System.Text.Encoding]::UTF8)) {
        throw 'Карта групп перенесена из публичной ветки с изменениями.'
    }
    if ([System.IO.File]::ReadAllText($products, [System.Text.Encoding]::UTF8) -ne $productsPayload) {
        throw 'Товарный справочник не перенесён из публичной ветки без изменений.'
    }

    $preservedProducts = '{"schemaVersion":1,"revision":"preserved","groups":[]}'
    [System.IO.File]::WriteAllText($products, $preservedProducts, [System.Text.UTF8Encoding]::new($false))
    Remove-Item -LiteralPath (Join-Path $publicRoot 'products.json')
    & $refreshScript -FromPublic -PublicDataPath $publicRoot -ReferenceTime $generatedAt.AddDays(7) `
        -DestinationPath $destination -MetadataPath $metadata -HistoryDestinationPath $history `
        -GroupsDestinationPath $groups -ProductsDestinationPath $products
    if ([System.IO.File]::ReadAllText($products, [System.Text.Encoding]::UTF8) -ne $preservedProducts) {
        throw 'Отсутствующий products.json не должен затирать встроенный справочник.'
    }

    $invalidProducts = '{"schemaVersion":1,"revision":"invalid","groups":[{"id":"grocery","name":"Бакалея","sourceUrl":"https://честныйзнак.рф/business/projects/grocery/mark_goods/","sourceHeading":"Перечень","sourceHash":"abc","revision":"g1","changedAt":"2026-09-01T00:00:00Z","checkedAt":"2026-09-01T00:00:00Z","rows":[]}]}'
    [System.IO.File]::WriteAllText((Join-Path $publicRoot 'products.json'), $invalidProducts, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($destination, '{"stale":true}', [System.Text.UTF8Encoding]::new($false))
    $productsWarnings = @()
    & $refreshScript -FromPublic -PublicDataPath $publicRoot -ReferenceTime $generatedAt.AddDays(7) `
        -DestinationPath $destination -MetadataPath $metadata -HistoryDestinationPath $history `
        -GroupsDestinationPath $groups -ProductsDestinationPath $products -WarningVariable productsWarnings
    if ([System.IO.File]::ReadAllText($products, [System.Text.Encoding]::UTF8) -ne $preservedProducts) {
        throw 'Повреждённый products.json не должен затирать встроенный справочник.'
    }
    if (($productsWarnings -join ' ') -notmatch 'товарн.*поврежд') {
        throw 'Повреждённый products.json должен быть явно диагностирован.'
    }
    if ([System.IO.File]::ReadAllText($destination, [System.Text.Encoding]::UTF8) -ne $sourcePayload) {
        throw 'Повреждённый products.json не должен блокировать обновление календарных ресурсов.'
    }
    $invalidProducts = $productsPayload | ConvertFrom-Json
    $invalidProducts.groups[0].examples = @($null)
    [System.IO.File]::WriteAllText((Join-Path $publicRoot 'products.json'), ($invalidProducts | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
    & $refreshScript -FromPublic -PublicDataPath $publicRoot -ReferenceTime $generatedAt.AddDays(7) `
        -DestinationPath $destination -MetadataPath $metadata -HistoryDestinationPath $history `
        -GroupsDestinationPath $groups -ProductsDestinationPath $products
    if ([System.IO.File]::ReadAllText($products, [System.Text.Encoding]::UTF8) -ne $preservedProducts) {
        throw 'Null внутри массива справочника не должен попадать во встроенную версию.'
    }
    $writtenMetadata = [System.IO.File]::ReadAllText($metadata, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
    foreach ($invalidCase in @('legacy', 'scope')) {
        $invalidProducts = $productsPayload | ConvertFrom-Json
        if ($invalidCase -eq 'legacy') { $invalidProducts.schemaVersion = 1 }
        else { $invalidProducts.groups[0].scope.names = $null }
        [System.IO.File]::WriteAllText((Join-Path $publicRoot 'products.json'), ($invalidProducts | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
        & $refreshScript -FromPublic -PublicDataPath $publicRoot -ReferenceTime $generatedAt.AddDays(7) `
            -DestinationPath $destination -MetadataPath $metadata -HistoryDestinationPath $history `
            -GroupsDestinationPath $groups -ProductsDestinationPath $products
        if ([System.IO.File]::ReadAllText($products, [System.Text.Encoding]::UTF8) -ne $preservedProducts) {
            throw "Старый каталог или повреждённый scope не должен затирать встроенный: $invalidCase"
        }
    }
    if ([DateTimeOffset]$writtenMetadata.retrievedAt -ne $generatedAt) {
        throw 'В метаданные не перенесено время публичного манифеста.'
    }

    $manifestPath = Join-Path $publicRoot 'manifest.json'
    [System.IO.File]::WriteAllText($manifestPath, $manifest.Replace($verified.snapshotId, 'wrong-id'))
    $wrongIdRejected = $false
    try { & $refreshScript -FromPublic -PublicDataPath $publicRoot -ReferenceTime $generatedAt -ValidateOnly }
    catch { $wrongIdRejected = $_.Exception.Message -match 'идентификатор' }
    if (-not $wrongIdRejected) { throw 'Нельзя принимать другой снимок с тем же числом событий.' }
    [System.IO.File]::WriteAllText($manifestPath, $manifest)

    $staleRejected = $false
    try {
        & $refreshScript `
            -FromPublic `
            -PublicDataPath $publicRoot `
            -ReferenceTime $generatedAt.AddDays(7).AddTicks(1) `
            -ValidateOnly
    }
    catch {
        $staleRejected = $_.Exception.Message -match 'старше 7 дней'
    }
    if (-not $staleRejected) {
        throw 'Режим -FromPublic должен отклонять снимок старше 7 дней.'
    }

    Write-Host 'Проверка update-bundled.ps1 пройдена.'
}
finally {
    $resolvedTestRoot = [System.IO.Path]::GetFullPath($testRoot)
    $workPrefix = $workRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    if ($resolvedTestRoot.StartsWith($workPrefix, [System.StringComparison]::OrdinalIgnoreCase) -and
        (Test-Path -LiteralPath $resolvedTestRoot)) {
        Remove-Item -LiteralPath $resolvedTestRoot -Recurse -Force
    }
}
