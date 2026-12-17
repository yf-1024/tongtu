import type { Changeset } from '../core/commands/Changeset';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { ParcelCache } from '../core/parcels/ParcelCache';
import type { RoadPick, RoadRenderer } from '../render/roads/RoadRenderer';
import type { SceneRenderer } from '../render/SceneRenderer';
import type { EditorContext, HintText, NoticeTone, StatusReading } from '../tools/EditorContext';
import { useUiStore } from '../ui/store';
import { createEditorActions } from './editorActions';
import type { FloatingLabel } from './FloatingLabel';
import type { RoadAnalysis } from './RoadAnalysis';
import type { VehicleSelection } from './VehicleSelection';
import type { ViewReveal } from './ViewReveal';
import type { WorldLabels } from './WorldLabels';

/** 工具用到的 app 部件；network、geometry、revision 换地图后会变，每次现取。 */
export interface EditorParts {
  network(): RoadNetwork;
  geometry(): GeometryCache;
  parcels(): ParcelCache;
  revision(): number;
  readonly renderer: SceneRenderer;
  readonly roads: RoadRenderer;
  readonly autoSignals: boolean;
  readonly label: FloatingLabel;
  readonly worldLabels: WorldLabels;
  readonly reveal: ViewReveal;
  readonly selection: VehicleSelection;
  readonly analysis: RoadAnalysis;
  execute(label: string, changeset: Changeset): void;
  setHint(text: HintText): void;
  setStatusReading(reading: StatusReading | null): void;
  notify(text: string, tone?: NoticeTone, detail?: string): void;
  exitTool(): void;
}

/** 给工具的编辑接口。 */
export function createEditorContext(p: EditorParts): EditorContext {
  const actions = createEditorActions(
    () => ({ network: p.network(), geometry: p.geometry(), blocks: p.parcels().blocks, parcels: p.parcels() }),
    (label, cs) => p.execute(label, cs),
  );
  return {
    get network() {
      return p.network();
    },
    get geometry() {
      return p.geometry();
    },
    get parcels() {
      return p.parcels();
    },
    get revision() {
      return p.revision();
    },
    camera: p.renderer.cameraController,
    autoSignals: p.autoSignals,
    execute: (label, cs) => p.execute(label, cs),
    actions,
    setHint: (text) => p.setHint(text),
    setStatusReading: (reading) => p.setStatusReading(reading),
    notify: (text, tone, detail) => p.notify(text, tone, detail),
    pickRoad: (x, y) => pickRoad(p.renderer, p.roads, x, y),
    showLabel: (x, y, lines, away) => p.label.show(x, y, lines, away),
    hideLabel: () => p.label.hide(),
    showProfile: (profile) => useUiStore.setState({ profile }),
    showWorldLabels: (labels) => p.worldLabels.set(labels),
    reveal: (points) => p.reveal.request(points),
    exitTool: () => p.exitTool(),
    get infoViewOpen() {
      return useUiStore.getState().infoPage !== null;
    },
    // 先找车和行人，都没有再找路段、路口（路段用车、路口统计）
    vehicles: {
      pickAt: (x, y) => {
        if (p.selection.pickAt(x, y)) {
          p.analysis.clear();
          return true;
        }
        return p.analysis.select(pickRoad(p.renderer, p.roads, x, y));
      },
      pickVehicleAt: (x, y) => {
        if (!p.selection.pickAt(x, y)) return false;
        p.analysis.clear();
        return true;
      },
      get hasSelection() {
        return p.selection.hasSelection || p.analysis.hasSelection;
      },
      clear: () => {
        p.selection.clear();
        p.analysis.clear();
      },
    },
  };
}

function pickRoad(renderer: SceneRenderer, roads: RoadRenderer, screenX: number, screenY: number): RoadPick | null {
  const el = renderer.renderer.domElement;
  const w = Math.max(1, el.clientWidth);
  const h = Math.max(1, el.clientHeight);
  return roads.pick((screenX / w) * 2 - 1, -(screenY / h) * 2 + 1, renderer.camera);
}
