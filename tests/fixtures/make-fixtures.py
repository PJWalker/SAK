"""Generates small import fixtures (HTML page, MHT with image, DOCX)."""
import base64, os, zipfile, io
here = os.path.dirname(os.path.abspath(__file__))
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAJklEQVR4nGNkYPj/n4EIwESMolGFDAwMDKMBgxjAwMDAwMDAwAAAP1kDB4ZHQqUAAAAASUVORK5CYII=')
article = """<!DOCTYPE html><html><head><title>Field Guide to Service Desks</title><link rel="canonical" href="https://example.org/guide"></head><body>
<nav><a href="/">Home</a> | <a href="/about">About</a> | <a href="/shop">Shop</a></nav>
<div class="ad">BUY NOW! Limited offer!</div>
<article><h1>Field Guide to Service Desks</h1><p class="byline">By Jo Example</p>
""" + "".join(f"<p>Paragraph {i}: a service desk is the single point of contact between a service provider and its users. It handles incidents, requests and communication, and keeps a <b>knowledge base</b> of fixes.</p>" for i in range(8)) + """
<h2>Triage</h2><ul><li>Log every ticket</li><li>Classify by <em>impact</em> and urgency</li></ul>
<pre><code>priority = impact * urgency</code></pre></article>
<footer>Copyright 2026. Privacy. Terms. Cookies.</footer></body></html>"""
open(os.path.join(here, 'article.html'), 'w').write(article)

mht = """MIME-Version: 1.0\r
Content-Type: multipart/related; boundary="----=_NextPart_000"\r
Snapshot-Content-Location: https://example.org/runbook\r
\r
------=_NextPart_000\r
Content-Type: text/html; charset="utf-8"\r
Content-Transfer-Encoding: quoted-printable\r
Content-Location: https://example.org/runbook\r
\r
<html><head><title>VPN Runbook</title></head><body><h1>VPN Runbook</h1><p>Reset the client, then re=\r
connect. Caf=C3=A9 Wi-Fi blocks UDP.</p><img src=3D"https://example.org/diagram.png" alt=3D"diagram"></body></html>\r
------=_NextPart_000\r
Content-Type: image/png\r
Content-Transfer-Encoding: base64\r
Content-Location: https://example.org/diagram.png\r
\r
""" + base64.b64encode(PNG).decode() + """\r
------=_NextPart_000--\r
"""
open(os.path.join(here, 'page.mht'), 'w', newline='').write(mht)

ct = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
rels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
drels = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>'
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
img = '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="76200" cy="76200"/><wp:docPr id="1" name="Picture 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
doc = f'<?xml version="1.0" encoding="UTF-8"?><w:document {W}><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Onboarding Checklist</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">New starters need a </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>laptop</w:t></w:r><w:r><w:t xml:space="preserve"> and VPN access.</w:t></w:r></w:p>{img}</w:body></w:document>'
with zipfile.ZipFile(os.path.join(here, 'doc.docx'), 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', ct); z.writestr('_rels/.rels', rels); z.writestr('word/_rels/document.xml.rels', drels)
    z.writestr('word/document.xml', doc); z.writestr('word/media/image1.png', PNG)
print('fixtures written')
