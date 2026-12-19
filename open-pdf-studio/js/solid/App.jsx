import { isMobile, isPhoneScreen } from '../core/platform.js';
import MobileApp from './MobileApp.jsx';
import MenuBar from './components/menubar/MenuBar.jsx';
import DocumentTabs from './components/DocumentTabs.jsx';
import CanvasScrollbars from './components/CanvasScrollbars.jsx';
import FindBar from './components/FindBar.jsx';
import FormFieldsBar from './components/FormFieldsBar.jsx';
import PdfABar from './components/PdfABar.jsx';
import HandtekeningBar from './components/HandtekeningBar.jsx';
import UnreadMarkupsBar from './components/UnreadMarkupsBar.jsx';
import ValueChangeBar from './components/ValueChangeBar.jsx';
import NotificationBar from './components/NotificationBar.jsx';
import StatusBar from './components/StatusBar.jsx';
import NavigationBar from './components/NavigationBar.jsx';
import MarkupsDock from './components/MarkupsDock.jsx';
import PropertiesToolbar from './components/PropertiesToolbar.jsx';
import WorkflowBar from './components/WorkflowBar.jsx';
import TooltipLayer from './components/TooltipLayer.jsx';
import { installRegionCycle } from '../ui/chrome/region-cycle.js';
import MultiViewPanes from './components/MultiViewPanes.jsx';
import { isSplitView, splitOrientation, activePaneIndex } from './stores/multiViewStore.js';
import AppMenu from './components/app-menu/AppMenu.jsx';
import DialogHost from './components/DialogHost.jsx';
import ContextMenu from './components/ContextMenu.jsx';
import LoadingOverlay from './components/LoadingOverlay.jsx';
import TaskProgressLayer from './components/TaskProgress.jsx';
import TypeLengthHUD from './components/TypeLengthHUD.jsx';
import KeystrokeOverlay from './components/KeystrokeOverlay.jsx';
import BoxSizeOverlay from './components/BoxSizeOverlay.jsx';
import SketchModeBar from './components/SketchModeBar.jsx';
import FieldOverlays from './components/field/FieldOverlays.jsx';
import TourCoach from './components/TourCoach.jsx';
import { startTour } from '../tour/tours.js';
import { DockedToolPalette, FloatingToolPalette, DockTargets, PaletteContextMenu } from './components/ToolPalette.jsx';
import { DockedExtPalette, FloatingExtPalette, ExtDockTargets } from './components/ExtensionToolPalette.jsx';
import { DockedSymbolPalette, FloatingSymbolPalette, SymbolSettingsDialog } from './components/SymbolPalette.jsx';
import SchedulePanel from './components/SchedulePanel.jsx';
import PanelHost from './components/panels/PanelHost.jsx';
import VerticalToolbar from './components/panels/VerticalToolbar.jsx';
import SymbolTypeEditor from './components/symbol-edit/SymbolTypeEditor.jsx';
import { getRegisteredPalettes } from '../plugins/palette-registry.js';
import { leftOrder, rightOrder } from './stores/paletteOrder.js';
import { useTranslation } from '../i18n/useTranslation.js';
import { isTauri } from '../core/platform.js';
import { state } from '../core/state.js';
import { edition } from '../editions/active.js';
import { meldLegeStart, WEB_SESSIE_SLEUTEL } from '../core/sessie-herstel.js';
import { For, ErrorBoundary, Show, createEffect, createSignal, lazy, onCleanup, onMount } from 'solid-js';
import { compareActive, compareFocused } from '../compare/compare-store.js';
import { tabletLayout } from './stores/tabletStore.js';
import TabletToolStrip from './components/tablet/TabletToolStrip.jsx';
import TabletMarkupsPane from './components/tablet/TabletMarkupsPane.jsx';
import TabletShell from './components/tablet/TabletShell.jsx';
import TabletPropertiesPane from './components/tablet/TabletPropertiesPane.jsx';
import TabletSheetIndex from './components/tablet/TabletSheetIndex.jsx';

// Compare mode is rare: its view (and the compare engine it pulls in) loads
// the first time a comparison starts, then stays mounted.
const CompareView = lazy(() => import('./components/compare/CompareView.jsx'));
const [compareUsed, setCompareUsed] = createSignal(false);

function OrderedDockedPalettes(props) {
  // A tablet docks the tool strip instead (components/tablet/).
  if (tabletLayout) return null;
  const order = () => props.side === 'left' ? leftOrder() : rightOrder();
  const extPalettes = () => getRegisteredPalettes();

  // Build list of all palette ids: 'tool' (built-in) + extension palette ids
  const allIds = () => {
    const o = order();
    const extIds = extPalettes().map(p => p.id);
    const all = ['tool', 'symbols', ...extIds];
    // Ordered ones first, then any remaining (for palettes not yet in the order list)
    const ordered = [...o.filter(id => all.includes(id)), ...all.filter(id => !o.includes(id))];
    // Right side: first docked should be closest to the edge (rightmost in DOM), so reverse
    return props.side === 'right' ? ordered.slice().reverse() : ordered;
  };

  return (
    <For each={allIds()}>
      {(id) => {
        if (id === 'tool') {
          return <DockedToolPalette side={props.side} />;
        }
        if (id === 'symbols') {
          return <DockedSymbolPalette side={props.side} />;
        }
        const descriptor = extPalettes().find(p => p.id === id);
        return descriptor ? <DockedExtPalette side={props.side} descriptor={descriptor} /> : null;
      }}
    </For>
  );
}

function DesktopApp() {
  const { t } = useTranslation('common');
  const extPalettes = () => getRegisteredPalettes();
  createEffect(() => { if (compareActive()) setCompareUsed(true); });
  // F6 / Shift+F6 move between the window's regions.
  onMount(() => onCleanup(installRegionCycle(document)));

  return (
    <div class="desktop-workspace" classList={{ 'comparison-focused': compareFocused(), 'tablet-workspace': tabletLayout }}>
      {/* A tablet (js/core/tablet-layout.js): the menu button and the
          workflow tabs share one row; the document tabs and the properties
          share the next. */}
      <Show when={tabletLayout} fallback={<>
        <MenuBar />

        {/* Workflow tabs, their tools and Quick Access (the 'standard' toolbar). */}
        <WorkflowBar />
        <PropertiesToolbar />

        <NotificationBar />
        <DocumentTabs />
      </>}>
        <div class="tablet-top-row">
          <MenuBar />
          <WorkflowBar />
        </div>
        <NotificationBar />
        <div class="tablet-second-row">
          <DocumentTabs />
          <PropertiesToolbar />
        </div>
      </Show>

      <div class="content">
        <PanelHost host="left" />
        <OrderedDockedPalettes side="left" />
        {/* Tablet: the tool strip (CSS puts it on the writing hand's side). */}
        <Show when={tabletLayout}><TabletToolStrip /></Show>

        {/* Tablet: Properties beside the drawing (840 dp and wider), away from the writing hand. */}
        <Show when={tabletLayout}><TabletPropertiesPane slot="side" /></Show>
        {/* Tablet: the sheet index pinned beside the drawing (840 dp and wider), away from the tool strip. */}
        <Show when={tabletLayout}><TabletSheetIndex slot="side" /></Show>

        <div class="main-view">
          <DockTargets />
          <For each={extPalettes()}>
            {(p) => <ExtDockTargets descriptor={p} />}
          </For>
          <FindBar />

          <div id="placeholder" class="draw-empty-state">
            <div class="draw-empty-inner">
              <img class="draw-empty-mark" src={edition.logoPath} alt="" />
              <span class="draw-empty-eyebrow">OCULITH DRAW / DRAWING WORKSPACE</span>
              <h2>{edition.home?.title?.() || 'Start a drawing review'}</h2>
              <p>{edition.home?.description?.() || 'Open a plan set to place symbols, mark up details, and measure the work.'}</p>
              <div class="draw-empty-actions">
                <button class="draw-open-button" type="button"
                  onClick={() => import('../pdf/loader.js').then(m => m.openPDFFile())}>
                  Open PDF drawing
                </button>
                <For each={edition.home?.actions || []}>{(action) =>
                  <button class="draw-extension-button" type="button" onClick={() => action.run()}>{action.label()}</button>
                }</For>
                <button class="draw-extension-button" type="button" data-tour-start onClick={() => startTour()}>Take the tour</button>
                <span class="draw-empty-shortcut">Ctrl+O</span>
              </div>
              <span class="draw-empty-note">Tool Chest · Markup · Measurements · Layers</span>
              {/* De webversie bewaart geen sessie. Dat zeggen is eerlijker dan
                  een voorkeur die daar nooit iets doet (#456). */}
              <Show when={meldLegeStart({ inTauri: isTauri() })}>
                <p class="placeholder-note">{t(WEB_SESSIE_SLEUTEL)}</p>
              </Show>
            </div>
          </div>

          <FormFieldsBar />

          <PdfABar />

          <HandtekeningBar />

          <UnreadMarkupsBar />

          <ValueChangeBar />

          {/* Progress cards of long work: placed over the drawing area's corner (absolute),
              so out of the column's flow; the Navigation bar stays its last child. */}
          <TaskProgressLayer />

          {/* MultiView (docs/reference/editor/workspace.md): display: contents while unsplit,
              a grid of split tab rows + views when split. #pdf-container is
              the live view and never moves in the DOM. */}
          <div class="mv-panes" data-split={splitOrientation() || 'none'} data-live={activePaneIndex()}>
            <Show when={isSplitView()}>
              <MultiViewPanes />
            </Show>
            <div id="pdf-container">
              <div id="canvas-wrapper">
                <div id="canvas-container" class="single-page-container">
                  <canvas id="pdf-canvas"></canvas>
                  <canvas id="text-highlight-canvas"></canvas>
                  <canvas id="annotation-canvas"></canvas>
                </div>
                <div id="continuous-container" class="continuous-container"></div>
              </div>
              <CanvasScrollbars />
              <Show when={compareUsed()}><CompareView /></Show>
            </div>
          </div>
          {/* Tablet: the Markups list docked under the drawing (600-839 dp) or as a sheet. */}
          <Show when={tabletLayout}><TabletMarkupsPane slot="bottom" /></Show>
          {/* Tablet: Properties under the drawing (600-839 dp) or as a sheet. */}
          <Show when={tabletLayout}><TabletPropertiesPane slot="bottom" /></Show>
          <NavigationBar />
        </div>

        {/* Tablet: the Markups list beside the drawing (840 dp and wider). */}
        <Show when={tabletLayout}><TabletMarkupsPane slot="side" /></Show>

        <OrderedDockedPalettes side="right" />
        <VerticalToolbar />
        <PanelHost host="right" />
      </div>

      <MarkupsDock />
      <StatusBar />

      <AppMenu />
      <DialogHost />
      <ContextMenu />
      <FloatingToolPalette />
      <FloatingSymbolPalette />
      <For each={extPalettes()}>
        {(p) => <FloatingExtPalette descriptor={p} />}
      </For>
      <PaletteContextMenu />
      <SymbolSettingsDialog />
      <SymbolTypeEditor />
      <SchedulePanel />
      <LoadingOverlay />
      <TypeLengthHUD />
      <KeystrokeOverlay />
      {/* A tablet has the size in its Properties pane, with - and + buttons. */}
      <Show when={!tabletLayout}><BoxSizeOverlay /></Show>
      <SketchModeBar />
      <FieldOverlays />
      <TourCoach />
      <TooltipLayer />
      <Show when={tabletLayout}><TabletShell /></Show>
    </div>
  );
}

export default function App() {
  // Phones get the small viewer; tablets get the full editor.
  if (isMobile() && isPhoneScreen()) {
    return <MobileApp />;
  }
  return <DesktopApp />;
}
