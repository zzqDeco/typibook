export {
  Button,
  Badge,
  StatusPill,
  Tabs,
  SegmentedControl,
  Card,
  Select,
  EmptyState,
  ThemeSwitcher,
  Modal,
} from "./primitives";
export type {
  ButtonProps,
  ButtonVariant,
  ButtonSize,
  BadgeProps,
  BadgeTone,
  StatusPillProps,
  TabOption,
  TabsProps,
  SegmentedOption,
  SegmentedControlProps,
  CardProps,
  SelectOption,
  SelectProps,
  EmptyStateProps,
  ThemeSwitcherProps,
  ModalProps,
} from "./primitives";

export { ManuscriptSurface } from "./ManuscriptSurface";
export type {
  ManuscriptSpanItem,
  ManuscriptSurfaceProps,
} from "./ManuscriptSurface";

export { ClauseDiffViewer } from "./ClauseDiffViewer";
export type {
  ClauseSegmentView,
  DiffHunkView,
  HardGateSummaryView,
  ClauseDiffViewerProps,
} from "./ClauseDiffViewer";

export { DiagnosticCard } from "./DiagnosticCard";
export type {
  DiagnosticLayerView,
  DiagnosticSeverityView,
  DiagnosticStatusView,
  DiagnosticCardProps,
} from "./DiagnosticCard";

export { TensionPhaseChart } from "./TensionPhaseChart";
export type {
  TensionPhaseKind,
  TensionChapterPoint,
  TensionPhaseChartProps,
} from "./TensionPhaseChart";

export { ArcTrajectoryCard } from "./ArcTrajectoryCard";
export type {
  KnowingChipLevel,
  ArcRecentEventItem,
  ArcTrajectoryCardProps,
} from "./ArcTrajectoryCard";

export { TraceInspector } from "./TraceInspector";
export type {
  TraceZoomPullItem,
  TraceWireFrameItem,
  TraceSnapshotView,
  TraceInspectorProps,
} from "./TraceInspector";
