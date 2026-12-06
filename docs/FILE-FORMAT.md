# File format

Oculith Draw Foundation has no file format of its own for drawings. It reads and writes ordinary PDF files. This page lists what it writes into a PDF, and what another PDF reader sees.

## Principles

- **Standard first.** Every markup is a standard PDF annotation (ISO 32000) with a normal appearance stream (`/AP /N`). Any reader can show and print it.
- **Private keys for the rest.** Data that has no standard key goes into private keys whose names start with `OPS_`. Other readers ignore them. Oculith Draw reads them back to restore the markup exactly.
- **Untouched objects stay the same.** A save rewrites only what changed. A markup from another program that you did not touch keeps its object and every key. An edited markup keeps its object number and its place in `/Annots`.
- **Bounded input.** PDFs are untrusted. Every private value has a size limit and is validated on read. A malformed value is ignored.
- **Text values.** Structured private values are JSON in a PDF text string, usually UTF-16 hex. Names and labels are PDF text strings.

## Markups as annotations

`OPS_Subtype` on the annotation names the app's own type when the PDF subtype is shared by several types.

| Markup | PDF subtype | Notes |
|---|---|---|
| Rectangle | `/Square` | |
| Ellipse, circle | `/Circle` | |
| Line, arrow, dimension | `/Line` | Heads in `/LE` |
| Pen | `/Ink` | |
| Polyline | `/PolyLine` | |
| Arc | `/PolyLine` | `OPS_Subtype arc`; `/Vertices` are 37 points along the arc; the arc itself in `OPS_CenterX`, `OPS_CenterY`, `OPS_Radius`, `OPS_StartAngle`, `OPS_EndAngle` (see [Arcs](#arcs)) |
| Spline, curved arrow | `/PolyLine` | `OPS_Subtype` `spline`, `splineArrow`; the clicked control points in `OPS_Points` |
| Polygon, cloud, Cloud+ | `/Polygon` | `OPS_Subtype` `cloud` or `cloudPolyline` for clouds |
| Hatch (filled area) | `/Polygon` | `OPS_Subtype filledArea`, holes in `OPS_Holes`; for an outline with arc segments `OPS_ArcFlags` and `OPS_ArcBulges`, one entry per vertex |
| Text box, callout, typewriter | `/FreeText` | Callouts use `/IT /FreeTextCallout`, typewriters `/IT /FreeTextTypeWriter`; rich text in `/RC`, text style in `/DS` |
| Note, flag | `/Text` | A flag uses the `/Flag` icon |
| Text highlight, underline, strikeout, squiggly | Text markup subtypes | Quad points along the text |
| Stamp, image, signature | `/Stamp` | |
| Hyperlink | `/Link` | `/URI`, `/Dest` or `/GoToR` action |
| File attachment | `/FileAttachment` | `/Name /PushPin`, the file embedded through `/FS` |
| Count | `/Square` | `OPS_Subtype count` |
| Length | `/Line` | `/IT /LineDimension` with `/Measure` |
| Area, volume | `/Polygon` | `/IT /PolygonDimension` |
| Perimeter, polylength, angle, run (conduit, tray, wireway, pipe, duct) | `/PolyLine` | `/IT /PolyLineDimension` where it applies |
| Quantity or legend table | `/Square` | `OPS_Subtype scheduleTable` |
| Parametric symbol | `/Square` | `OPS_Subtype parametricSymbol` |

Every written markup also gets `/P` (its page), `/NM` (a unique name, kept from the file or created once), `OPS_MarkupIdV1` (its id, see [Markup ids](#markup-ids)), `/T` (author), `/CreationDate` and `/M`, and `/Subj` when it has a subject. The comment is `/Contents`. For a measurement, `/Contents` holds the measured text.

## Markup ids

Every markup the editor writes carries its id in `OPS_MarkupIdV1`: 1 to 64 letters, digits, `-` or `_`. Photos, issue links, exports and repeat imports refer to a markup by this id, so it stays the same through save and reopen, for every kind of markup.

- **On open** the id is `OPS_MarkupIdV1`. A markup without it (made by another program, or saved by an older version) takes its `/NM` as its id when that is a valid id. Otherwise it gets a new id once, which the next save writes. Opening a file never marks it modified.
- **`/NM` and the id.** `/NM` stays the markup's PDF name: other programs and the standard links (`/IRT` replies and groups) use it, and the editor keeps it as read. The id is the editor's own key. For a markup made in the editor the two are different values; for one taken over from another program they start out equal.
- **Unique in the document.** When a file holds the same id twice (a page copied in another program, merged files), one markup keeps it and each other one gets that id followed by `-p<page>-<n>`. The keeper is decided by rule, not by the order the pages happen to be read in: a markup that carries the id in `OPS_MarkupIdV1`, before one whose own data names it (a run saved by a version before the key has its id as `rid` in `OPS_MeasureExtra` or `OPS_RunV1`), before one that only has it as `/NM`; then the one on the lowest page, then the first in its page's `/Annots`. The editor reads the id claims of all pages before it gives any page's markups their ids, so the result is the same on every open and on every device, also when a higher page is shown first. When pages are inserted, removed or moved while the file is open, each page keeps the place it was opened with for this rule and a new page counts after them, so the markups of pages not shown yet get the ids they would have had. The next save writes the repaired ids. A copy made in the editor (duplicate, paste, offset copy) always gets a new id.
- **Untouched markups.** A markup from another program that you did not touch keeps its object as it is, without the key; on the next open its id comes from its `/NM` again.
- **XFDF.** An exported markup's `name` is its id. On import, a markup whose `name` is the id of a markup already in the drawing, or the `/NM` of exactly one, is not added again. Otherwise the name becomes the new markup's id when it is valid and not in use.

## Private keys on annotations

### General

| Key | Meaning |
|---|---|
| `OPS_Subtype` | The app's markup type |
| `OPS_MarkupIdV1` | The markup's id, on every markup (see [Markup ids](#markup-ids)) |
| `OPS_ExactV1` | JSON of the markup's own numbers and colours (coordinates, sizes, point lists, an arc's angles) as the drawing held them, used on open where a value read from the standard keys differs from it by rounding only |
| `OPS_FillOpacity` | Fill opacity separate from stroke opacity |
| `OPS_NoStroke` | A shape drawn without a border |
| `OPS_LineHeads`, `OPS_HeadSize` | Line ending styles and size |
| `OPS_FontSize` | Label size of a measurement |
| `OPS_LineStyle` | A custom line style definition, so the style survives on another machine |
| `OPS_Hatch`, `OPS_HatchPattern`, `OPS_HatchAngle`, `OPS_HatchScale`, `OPS_HatchColor`, `OPS_HatchDef` | Hatch settings; `OPS_HatchDef` carries an imported `.pat` pattern |
| `OPS_GroupPathV1` | Nested group levels, beside the standard `/IRT` group links and `/GroupNesting` name |
| `OPS_CaptionTemplateV1` | The markup's own caption template |
| `OPS_CarriedFromV1` | Where a slip-sheeted markup came from: sheet, revision, path, page, source id |
| `OPS_AssemblyIdV1` | The assembly attached to a count or length |
| `OPS_IfcCategory`, `OPS_IfcPredefined` | IFC class for the IFC report |

### Arcs

An arc is written as a `/PolyLine` of 37 points along it, which is what other readers draw, with `OPS_Subtype arc` and the arc itself in five numbers:

| Key | Meaning |
|---|---|
| `OPS_CenterX`, `OPS_CenterY` | The centre |
| `OPS_Radius` | The radius |
| `OPS_StartAngle`, `OPS_EndAngle` | Where the arc starts and ends, in radians from the x axis towards the y axis |

They are in the editor's page space of the page as it lies in the file: origin at the top left of the CropBox, y down, in page points times the user unit, before `/Rotate`. On a page with `/Rotate` the editor turns them back to the page as shown when it reads them. `OPS_ExactV1` holds the same five values as the drawing had them, so they come back without rounding.

On open the markup is an arc again when all five keys are there and the `/Vertices` still lie on that arc: the first on its start, the last on its end, every one on its circle. Otherwise it is the polyline the file shows: a `/PolyLine` without the keys is never turned into an arc by guessing from its points, and an arc that another program moved or reshaped while keeping the keys is read where that program left it. Versions before this one wrote the same keys but read an arc back as the 37-point polyline; such a file opens as arcs now, unless one of those versions changed and saved that page, which wrote the polyline without the keys.

### Measurements and scale

| Key | Meaning |
|---|---|
| `OPS_ArcRadius` | The radius an angle measurement's arc is drawn with, when it is not the default |
| `OPS_MeasureValue`, `OPS_MeasureUnit` | The computed value and its unit |
| `OPS_Holes` | Hole rings of an area |
| `OPS_MeasureExtra` | JSON for extra measurement kinds: polylength, volume, arc, run settings (kind, sizes, service, material, marks), fittings, bend totals, conductor fill, supports, slope fall, duct areas, and the run id that branches refer to |
| `OPS_RunV1` | The same JSON as `OPS_MeasureExtra` for a run that editors from before the pipe, duct and wireway runs cannot read (those kinds, the newer conduit types, tray styles and marks, support spacing, loading depth). Those editors carry an unknown key through a save and show the run as a plain perimeter measurement; this editor reads `OPS_RunV1` first. A run older editors read exactly stays under `OPS_MeasureExtra`. |
| `OPS_NoLabel` | The measurement draws no label |
| `OPS_PixelsPerUnit`, `OPS_ScaleRatio`, `OPS_Unit`, `OPS_Divisions`, `OPS_TotalUnits` | Scale regions and scale bars |

### Counts and symbols

| Key | Meaning |
|---|---|
| `OPS_CountCategory`, `OPS_CountNumber` | Count category and number |
| `OPS_MarkerStyle`, `OPS_SymbolId`, `OPS_SymbolSize`, `OPS_CountShowNumber` | A count drawn as a symbol |
| `OPS_Params` | Values of a parametric symbol |

A symbol count's appearance holds the symbol as vector paths and Helvetica text, with no image.

### Stamps and images

| Key | Meaning |
|---|---|
| `OPS_StampDesign` | JSON of the placed stamp: template id, name, colour, border, evaluated lines, image, size |
| `OPS_StampText`, `OPS_StampName` | Stamp text for search, and its name |
| `OPS_Crop`, `OPS_CropLeft`/`Right`/`Top`/`Bottom`, `OPS_Brightness`, `OPS_Contrast`, `OPS_Grayscale`, `OPS_TintColor` | Image adjustments |
| `OPS_LinkedPath` | The source path of a linked image |

### Custom column values

| Key | Column |
|---|---|
| `OPS_MarkupTextValue`, `OPS_MarkupTextValue2V1` | Text columns 1 and 2 |
| `OPS_MarkupChoiceValue`, `OPS_MarkupChoiceValue2V1` | Choice columns 1 and 2 (the selected label) |
| `OPS_MarkupNumberValue`, `OPS_MarkupNumberValue2V1` | Number columns 1 and 2 |
| `OPS_MarkupCheckmarkValue` | Checkmark column |

Formula results are computed when the list is built and are never stored on a markup.

### Capture and links

| Key | Meaning |
|---|---|
| `OPS_Capture` | References to the photos attached to the markup |
| `OPS_LinkPage`, `OPS_LinkFile` | Target page, and target file for a link to another PDF |
| `OPS_BatchLink` | The link was made by Batch Link, so Remove Batch Links may delete it |

### Layers

A markup on a markup layer carries the standard `/OC` key pointing at that layer's optional content group.

## Status and replies

A markup's review status is a standard reply: a `/Text` annotation with `/IRT` to the markup and `/State` and `/StateModel`. Replies are `/Text` annotations with `/IRT`. Other readers show both in their comment threads.

## Page entries

| Entry | Meaning |
|---|---|
| `/VP` viewport with `OPS_PageScale true` | The page scale: a standard `/Viewport` with a `/Measure` (`/RL`) dictionary, plus `OPS_Method`, `OPS_Precision` and, where the scale was set as a ratio, `OPS_ScaleRatio` (the form it was set in, such as `1:48`; shown again after a reopen while it still matches `/Measure`). Readers that support PDF measure dictionaries use the same scale |
| `/VP` viewport with `OPS_Viewport true` | A named viewport with its own scale: `/BBox`, `/Name`, `/Measure`, `OPS_Id`, `OPS_ScaleString`, `OPS_Units` |
| `OPS_Spaces` | The page's spaces: id, name, colour, outline path, parent, hidden |
| `OPS_Flattened` | The flatten record that lets Unflatten restore markups; absent when "allow unflatten" was off |

The app replaces only its own viewports (those marked `OPS_PageScale` or `OPS_Viewport`). Viewports written by other programs stay as they are. Space and viewport outlines are in default user space: the CropBox origin, without `/Rotate`.

## Catalog entries

| Key | Meaning |
|---|---|
| `OPS_MarkupTextColumn`, `OPS_MarkupTextColumn2V1` | Text column definitions |
| `OPS_MarkupChoiceColumnV1`, `OPS_MarkupChoiceColumnV2`, `OPS_MarkupChoiceColumn2V1`, `OPS_MarkupChoiceColumn2V2` | Choice column definitions; V2 adds the numeric value of each option, and V1 keeps a label-only copy for older readers |
| `OPS_MarkupNumberColumnV1`, `OPS_MarkupNumberColumn2V1` | Number column definitions |
| `OPS_MarkupCheckmarkColumnV1` | Checkmark column definition |
| `OPS_MarkupFormulaColumnV1`/`V2`/`V3` | The Formula column: name, source, multiplier, offset |
| `OPS_FormulaCaptionsV1` | Formula columns and caption templates from the Formulas dialog |
| `OPS_MarkupStatusSetV1` | The document's own status set |
| `OPS_ToolSequences` | Next value of each Tool Chest sequence, by prefix and suffix only |
| `OPS_AssembliesV1` | Assembly recipes: parts, quantities, units, unit prices |
| `OPS_StylePresets` | Saved style presets |
| `OPS_VectorSnippets` | Source data of pasted vector snippets |

Standard catalog entries the app writes or keeps:

- `/OCProperties`: one optional content group per markup layer, with visibility in `/D /OFF` and "not printable" as `/Usage /Print` plus a `/D /AS` print rule. Each group carries `OPS_LayerId`, `OPS_Color`, `OPS_Locked` and `OPS_Printable`. `/OCProperties /OPS_AnnotLayers` holds the panel order of the layers (empty ones included) and the current layer.
- `/Names /EmbeddedFiles`: the photos and attached files, so any reader lists them as attachments. Each photo's file specification carries `OPS_CaptureFileV1` with its id, size, date and markup.
- `/Outlines`: bookmarks. `/PageLabels`: page labels.

## Optional content (PDF layers)

The app keeps two kinds of optional content apart:

- **Markup layers**: groups that only markups point at with `/OC`. The app creates, renames, hides and deletes these.
- **Drawing layers**: groups that switch page content, such as CAD layers. The app keeps them unchanged.

A group written by another program that only markups use is adopted as a markup layer. It keeps its object; only what you change is written.

## What other readers see

| Item | In another PDF reader |
|---|---|
| Markups | Shown and printed from their appearance streams |
| Line styles, hatches, count symbols, stamps, runs | Shown as drawn: the appearance holds the paths and Helvetica text |
| Measurements | Shown with their label; standard `/Measure` data where the reader supports it |
| Page scale and named viewports | Read from `/VP` by readers that support PDF measure viewports |
| Markup layers | Listed as layers that switch the markups |
| Hidden markups | Hidden (annotation Hidden flag) |
| Status and replies | In the comment thread |
| Photos and attached files | Listed as attachments; attached files show as push pins |
| Batch links | Working links, including links between files |
| Custom column values, captions, spaces, sequences, assemblies | Not shown; kept in private keys |
| Flattened markups | Part of the page content |

A count opens in other readers as a rectangle-type annotation with its drawn marker. A caption is drawn only by Oculith Draw; it is not in the appearance stream.

## XFDF

**File ▸ Export ▸ Annotations (XFDF)** writes the markups of every page as standard XFDF elements (ISO 19444-1), each named by its markup id, with the page counted from 0. Where one element stands for several markup types the editor adds attributes of its own, whose names start with `ops`; other programs ignore them.

| Markup | Element | Own attributes |
|---|---|---|
| Rectangle, cloud, count, scale region, parametric symbol | `square` | `opstype`; a count: `opscountat` (its point), `opscountnumber`, `opscountcategory`, `opsmarkerstyle`, `opssymbolid`, `opssymbolsize`, `opscountshownumber` |
| Ellipse | `circle` | |
| Line, arrow, Length | `line` | `opstype measureDistance` with `intent LineDimension` |
| Polyline, perimeter, arc, angle | `polyline` | `opstype`; an arc: `opsarc` (centre x, centre y, radius, start angle, end angle; the vertices follow the arc); an angle: vertices first point, vertex, second point, with `opsarcradius`, `opsmeasurevalue`, `opsmeasuretext` |
| Polygon, Cloud+, hatch, area | `polygon` | `opstype` |
| Pen | `ink` | |
| Note, issue pin | `text` | `opsissue` |
| Text box, callout | `freetext` | leaders as `polyline` with `opstype textboxLeader` |
| Stamp | `stamp` | |
| Highlight, underline, strikeout | `highlight`, `underline`, `strikeout` | |

Every element may carry `opslayer` (the markup layer's name). Coordinates and measured values are written as the full numbers the drawing holds, so an export and import gives the same values back exactly. A Length, area or perimeter is measured again with the scale of the page it lands on; an angle keeps its value. A count drawn with an imported symbol needs that symbol on the importing device. A run is written as its perimeter, without its run data. Placed pictures, splines, typewriter text, hyperlinks and tables are not written to XFDF.

## Other files

Oculith Draw also reads and writes a few small JSON formats of its own:

- **Tool set file** (`.ocudraw-toolset`, `format: "ocudraw.tool-set-file"`): every Tool Chest tool type, up to 200 tools and 512 KB.
- **Portable tool set** (`format: "ocudraw.tool-set"`, versions 1 to 3): a strict exchange format for a subset of tool types, up to 50 tools and 64 KB.
- **Stamps** (`format: "ocudraw-stamps"`): user stamps.
- **Line styles** (`ocudraw.line-styles`, version 1): user line styles.
- **Compare plan** (`format: "ocudraw.compare-plan"`, version 1): the two document paths, page counts, alignment and confirmed page pairs. It holds no PDF bytes or results.
- **IFC report** (`.ifcreport`): the source PDF and every annotation mapped onto IFC classes; see the [user guide](GUIDE.md#ifc-report).

Each import is validated in full before anything changes. Extra fields or invalid values reject the file.
