import { useCallback, useState } from "react";
import {
  Background, BaseEdge, Controls, getBezierPath, MarkerType, Position, ReactFlow,
  type Edge, type EdgeProps, type Node, type OnSelectionChangeParams,
} from "@xyflow/react";
import type { GraphNode, KnowledgeGraph } from "@mail-risk-intelligence/shared";
import "@xyflow/react/dist/style.css";

const colors = {
  person: "#bfd6fc", organization: "#b4e3d1", account: "#f9d6a4",
  amount: "#e2cef5", location: "#f5c8d4",
} satisfies Record<GraphNode["kind"], string>;

type Relation = Edge<{ lane: number }>;

function RelationEdge(props: EdgeProps<Relation>) {
  const { sourceX, sourceY, targetX, targetY, source, target, label, markerEnd } = props;
  let [path, labelX, labelY] = getBezierPath(props);
  const lane = props.data?.lane ?? 0;
  if (lane || source === target) {
    const lift = source === target ? -100 - Math.abs(lane) : lane;
    path = `M ${sourceX} ${sourceY} C ${sourceX + 65} ${sourceY + lift}, ${targetX - 65} ${targetY + lift}, ${targetX} ${targetY}`;
    labelX = (sourceX + targetX) / 2;
    labelY = (sourceY + targetY) / 2 + lift * 0.75;
  }
  return <BaseEdge id={props.id} path={path} markerEnd={markerEnd} label={label} labelX={labelX} labelY={labelY}
    interactionWidth={0} />;
}
const edgeTypes = { relation: RelationEdge };

function layout(graph: KnowledgeGraph, selectedId: string | null) {
  const sorted = [...graph.nodes].sort((a, b) => a.kind.localeCompare(b.kind)
    || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const columns = Math.ceil(Math.sqrt(sorted.length));
  const nodes: Node[] = sorted.map((node, index) => ({
    id: node.id, data: { label: <span title={node.label}>{node.label}</span> },
    ariaLabel: `${node.kind}: ${node.label}`, selected: node.id === selectedId,
    position: { x: (index % columns) * 340, y: Math.floor(index / columns) * 160 },
    sourcePosition: Position.Right, targetPosition: Position.Left,
    style: { width: 180, height: 50, backgroundColor: colors[node.kind] },
  }));
  const groups = new Map<string, KnowledgeGraph["edges"]>();
  for (const edge of graph.edges) {
    const key = JSON.stringify([edge.fromId, edge.toId].sort());
    const group = groups.get(key);
    if (group) group.push(edge);
    else groups.set(key, [edge]);
  }
  const edges: Relation[] = [];
  for (const group of groups.values()) {
    group.forEach((edge, i) => edges.push({
      id: edge.id, source: edge.fromId, target: edge.toId, type: "relation", selectable: false,
      label: edge.predicate.replaceAll("_", " "), markerEnd: { type: MarkerType.ArrowClosed },
      data: { lane: (edge.fromId === edge.toId ? i : i - (group.length - 1) / 2) * 50 },
    }));
  }
  return { nodes, edges };
}

export function GraphCanvas({ graph, initialSelection, onSelect }: {
  graph: KnowledgeGraph; initialSelection: string | null; onSelect: (id: string | null) => void;
}) {
  const [{ nodes, edges }] = useState(() => layout(graph, initialSelection));
  const selectionChanged = useCallback(({ nodes }: OnSelectionChangeParams) => {
    onSelect(nodes[0]?.id ?? null);
  }, [onSelect]);
  return <div className="min-w-0">
    <ul className="graph-legend" aria-label="Entity types">
      {Object.entries(colors).map(([kind, color]) => <li key={kind}>
        <span style={{ background: color }} />{kind}
      </li>)}
    </ul>
    <div className="graph-canvas">
      <ReactFlow defaultNodes={nodes} defaultEdges={edges} edgeTypes={edgeTypes}
        nodesDraggable={false} nodesConnectable={false} deleteKeyCode={null} multiSelectionKeyCode={null}
        edgesFocusable={false} onSelectionChange={selectionChanged} fitView minZoom={0.03} maxZoom={2.5}>
        <Background /><Controls showInteractive={false} />
      </ReactFlow>
    </div>
  </div>;
}
