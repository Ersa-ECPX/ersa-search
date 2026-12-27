"""Build the local extension without a registry or npm dependencies."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import json

folder = Path(__file__).parent
manifest = json.loads((folder / "package.json").read_text())
version = manifest["version"]
metadata = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Id="ersa-intelligence" Version="{version}" Language="en-US" Publisher="ersa"/>
    <DisplayName>Ersa Intelligence</DisplayName>
    <Description xml:space="preserve">Local selection summaries</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.85.0"/>
    </Properties>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
  <Dependencies/>
  <Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets>
</PackageManifest>"""
types = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="vsixmanifest" ContentType="text/xml"/>
</Types>"""
target = folder.parent.parent / "target"
target.mkdir(exist_ok=True)
with ZipFile(target / "ersa-intelligence.vsix", "w", ZIP_DEFLATED) as archive:
    archive.writestr("[Content_Types].xml", types)
    archive.writestr("extension.vsixmanifest", metadata)
    for filename in ("package.json", "extension.js"):
        archive.write(folder / filename, f"extension/{filename}")
