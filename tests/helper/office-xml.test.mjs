import assert from "node:assert/strict";

import { test } from "vite-plus/test";

import { officeText } from "../../src/helper/files/office.ts";
import { officeZip } from "../support/office-fixtures.mjs";

test("office xml", () => {
  const read = (entries, format) =>
    officeText(officeZip(entries), format, {}).content;
  assert.equal(
    read(
      {
        "xl/workbook.xml":
          '<workbook><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml":
          '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1" s="3"/><c r="C1"><v>5</v></c></row><row r="2"/><row r="3"><c r="A3"><v/></c><c r="B3"><v>9</v></c></row></sheetData></worksheet>',
      },
      "xlsx"
    ),
    "Data\n1\t\t5\n\n\t9",
    "self-closing cells and rows preserve column positions, values and empty rows"
  );
  assert.equal(
    read(
      {
        "word/document.xml":
          '<w:document><w:body><w:p><w:r><w:t>First</w:t></w:r></w:p><w:p w:rsidR="1234"/><w:p><w:r><w:t/><w:t>Last</w:t></w:r></w:p></w:body></w:document>',
      },
      "docx"
    ),
    "First\n\nLast",
    "self-closing Word paragraphs preserve the empty paragraph and following text"
  );
  assert.equal(
    read(
      {
        "ppt/presentation.xml":
          '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst></p:presentation>',
        "ppt/_rels/presentation.xml.rels":
          '<Relationships><Relationship Id="first" Target="slides/slide1.xml"/><Relationship Id="second" Target="/ppt/slides/slide2.xml"/></Relationships>',
        "ppt/slides/slide1.xml":
          "<p:sld><a:p><a:r><a:t>One</a:t></a:r></a:p></p:sld>",
        "ppt/slides/slide2.xml":
          "<p:sld><a:p/><a:p><a:r><a:t>Two</a:t></a:r></a:p></p:sld>",
      },
      "pptx"
    ),
    "Slide 1\n\nTwo\nSlide 2\nOne",
    "slides follow presentation relationships rather than file numbers and preserve empty paragraphs"
  );
  console.log(
    "PASS: Office XML preserves self-closing cells, rows and paragraphs, and presentation slide order"
  );
});
