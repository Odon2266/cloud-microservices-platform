'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { getTelemetrySocket } from '@/lib/socket';

interface NodeItem {
  id: string;
  name: string;
  hostname?: string;
  type?: string;
  status: 'UP' | 'DEGRADED' | 'DOWN' | string;
  cpuThreshold: number;
  ramThreshold: number;
  latencyThresholdMs: number;
  lastSeenAt?: string;
}

interface MetricItem {
  id?: string;
  nodeId: string;
  cpuUsage: number;
  ramUsage: number;
  latencyMs: number;
  createdAt?: string;
}

interface AlertItem {
  id: string;
  nodeId: string;
  type: string;
  severity: string;
  message: string;
  observedValue: number;
  thresholdValue: number;
  isResolved: boolean;
  createdAt: string;
}

type AlertFilter = 'ALL' | 'ACTIVE' | 'RESOLVED';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3000';

function formatDateTime(iso?: string) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

async function fetchInitialMetrics(
  nodeList: NodeItem[],
): Promise<Record<string, MetricItem[]>> {
  const grouped: Record<string, MetricItem[]> = {};
  for (const n of nodeList) {
    grouped[n.id] = [];
  }

  try {
    const res = await fetch(`${API_URL}/metrics?limit=60`);
    if (!res.ok) return grouped;

    const data: MetricItem[] = await res.json();
    if (!Array.isArray(data)) return grouped;

    const ordered = [...data].sort((a, b) => {
      const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return ta - tb;
    });

    for (const item of ordered) {
      if (!item?.nodeId) continue;
      if (!grouped[item.nodeId]) grouped[item.nodeId] = [];
      grouped[item.nodeId] = [...grouped[item.nodeId], item].slice(-20);
    }
  } catch {
    // Si GET /metrics n'est pas exposé, le flux WebSocket prendra le relais
  }

  return grouped;
}

function CpuSparkline({
  values,
  threshold,
}: {
  values: number[];
  threshold: number;
}) {
  if (values.length < 2) {
    return (
      <p className="small text-secondary mt-3 mb-0">
        En attente de mesures pour tracer la courbe...
      </p>
    );
  }

  const width = 320;
  const height = 60;
  const maxVal = Math.max(100, threshold, ...values);
  const latestVal = values[values.length - 1] ?? 0;

  let strokeColor = '#38bdf8';
  let badgeClass = 'text-info';
  if (latestVal >= threshold) {
    strokeColor = '#f43f5e';
    badgeClass = 'text-danger';
  } else if (latestVal >= threshold * 0.8) {
    strokeColor = '#f59e0b';
    badgeClass = 'text-warning';
  }

  const coords = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * width;
    const clamped = Math.min(Math.max(v, 0), maxVal);
    const y = height - (clamped / maxVal) * (height - 10) - 5;
    return { x, y };
  });

  const polylinePoints = coords
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');

  return (
    <div className="mt-3 p-2 rounded border border-secondary-subtle bg-black bg-opacity-50">
      <div className="d-flex justify-content-between small text-secondary mb-1">
        <span>Historique CPU ({values.length} pts)</span>
        <span className={`${badgeClass} fw-semibold`}>
          {latestVal.toFixed(1)}%
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-100" style={{ height: '56px' }}>
        <polyline
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={polylinePoints}
        />
      </svg>
    </div>
  );
}

function UsageBar({
  label,
  value,
  threshold,
}: {
  label: string;
  value: number;
  threshold: number;
}) {
  const pct = Math.min(100, Math.max(0, value));
  let variant = 'bg-success';
  if (value >= threshold) {
    variant = 'bg-danger';
  } else if (value >= threshold * 0.8) {
    variant = 'bg-warning text-dark';
  }

  return (
    <div className="mb-3">
      <div className="d-flex justify-content-between small mb-1">
        <span className="text-light fw-medium">{label}</span>
        <span className="text-secondary">
          <strong className="text-light">{value}%</strong> / {threshold}%
        </span>
      </div>
      <div className="progress bg-dark border border-secondary-subtle" style={{ height: '8px' }}>
        <div
          className={`progress-bar ${variant}`}
          role="progressbar"
          style={{ width: `${pct}%` }}
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
        />
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const [nodes, setNodes] = useState<NodeItem[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [metricsByNode, setMetricsByNode] = useState<Record<string, MetricItem[]>>({});
  const [connected, setConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<AlertFilter>('ALL');

  const loadInitialData = useCallback(async (showSpinner = false) => {
    if (showSpinner) setRefreshing(true);
    try {
      const [nodesRes, alertsRes] = await Promise.all([
        fetch(`${API_URL}/nodes`),
        fetch(`${API_URL}/alerts`),
      ]);

      let loadedNodes: NodeItem[] = [];
      if (nodesRes.ok) {
        loadedNodes = await nodesRes.json();
        setNodes(loadedNodes);
      }
      if (alertsRes.ok) {
        setAlerts(await alertsRes.json());
      }
      if (loadedNodes.length > 0) {
        const initialHistory = await fetchInitialMetrics(loadedNodes);
        setMetricsByNode((prev) => {
          const merged: Record<string, MetricItem[]> = { ...initialHistory };
          for (const [nodeId, liveList] of Object.entries(prev)) {
            if (liveList.length > 0) {
              merged[nodeId] = [...(merged[nodeId] || []), ...liveList].slice(-20);
            }
          }
          return merged;
        });
      }
    } catch (err) {
      console.error('Erreur chargement initial :', err);
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadInitialData(false);

    const socket = getTelemetrySocket();

    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);

    const onMetricCreated = (payload: { metric?: MetricItem; node?: NodeItem }) => {
      if (payload?.node) {
        setNodes((prev) =>
          prev.map((n) => (n.id === payload.node!.id ? { ...n, ...payload.node } : n)),
        );
      }
      if (payload?.metric?.nodeId) {
        const nodeId = payload.metric.nodeId;
        setMetricsByNode((prev) => {
          const current = prev[nodeId] || [];
          const next = [...current, payload.metric!].slice(-20);
          return { ...prev, [nodeId]: next };
        });
      }
    };

    const onAlertTriggered = (alert: AlertItem) => {
      setAlerts((prev) => [alert, ...prev]);
    };

    const onAlertResolved = (updatedAlert: AlertItem) => {
      setAlerts((prev) =>
        prev.map((a) => (a.id === updatedAlert.id ? { ...a, ...updatedAlert } : a)),
      );
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('metric.created', onMetricCreated);
    socket.on('alert.triggered', onAlertTriggered);
    socket.on('alert.resolved', onAlertResolved);

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('metric.created', onMetricCreated);
      socket.off('alert.triggered', onAlertTriggered);
      socket.off('alert.resolved', onAlertResolved);
    };
  }, [loadInitialData]);

  async function handleResolveAlert(alertId: string) {
    try {
      const res = await fetch(`${API_URL}/alerts/${alertId}/resolve`, {
        method: 'PATCH',
      });
      if (res.ok) {
        const updated: AlertItem = await res.json();
        setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      }
    } catch (err) {
      console.error('Erreur résolution alerte :', err);
    }
  }

  function getStatusBadge(status: string) {
    if (status === 'UP') return 'badge text-bg-success';
    if (status === 'DEGRADED') return 'badge text-bg-warning';
    if (status === 'DOWN') return 'badge text-bg-danger';
    return 'badge text-bg-secondary';
  }

  const filteredAlerts = useMemo(() => {
    if (filter === 'ACTIVE') return alerts.filter((a) => !a.isResolved);
    if (filter === 'RESOLVED') return alerts.filter((a) => a.isResolved);
    return alerts;
  }, [alerts, filter]);

  const activeAlertsCount = useMemo(
    () => alerts.filter((a) => !a.isResolved).length,
    [alerts],
  );

  const nodeNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of nodes) {
      map[n.id] = n.name;
    }
    return map;
  }, [nodes]);

  return (
    <main className="container py-4 py-md-5">
      {/* En-tête */}
      <header className="d-flex flex-column flex-md-row justify-content-between align-items-md-center gap-3 pb-4 mb-4 border-bottom border-secondary-subtle">
        <div>
          <h1 className="h3 fw-bold text-light mb-1">Telemetry &amp; Alerts Monitor</h1>
          <p className="text-secondary mb-0">
            Supervision temps réel • <strong className="text-light">{nodes.length}</strong> nœud(s) •{' '}
            <strong className="text-light">{activeAlertsCount}</strong> alerte(s) active(s)
          </p>
        </div>

        <div className="d-flex align-items-center gap-2">
          <button
            type="button"
            onClick={() => loadInitialData(true)}
            disabled={refreshing}
            className="btn btn-outline-secondary btn-sm text-light"
          >
            {refreshing ? 'Actualisation...' : 'Actualiser'}
          </button>

          <span
            className={`badge rounded-pill px-3 py-2 ${
              connected ? 'text-bg-success' : 'text-bg-danger'
            }`}
          >
            {connected ? 'WS Connecté' : 'WS Déconnecté'}
          </span>
        </div>
      </header>

      {/* Nœuds */}
      <section className="mb-5">
        <h2 className="h5 fw-semibold text-light mb-3">Nœuds ({nodes.length})</h2>

        <div className="row g-4">
          {nodes.map((node) => {
            const history = metricsByNode[node.id] || [];
            const latest = history[history.length - 1];
            const cpuSeries = history.map((m) => m.cpuUsage);

            return (
              <div key={node.id} className="col-12 col-md-6">
                <div className="card h-100 bg-dark text-light border-secondary-subtle shadow-sm">
                  <div className="card-body">
                    <div className="d-flex justify-content-between align-items-start gap-2 mb-1">
                      <div className="d-flex align-items-center gap-2">
                        <h3 className="h6 fw-bold mb-0">{node.name}</h3>
                        {node.type && (
                          <span className="badge text-bg-secondary">{node.type}</span>
                        )}
                      </div>
                      <span className={getStatusBadge(node.status)}>{node.status}</span>
                    </div>

                    <p className="small text-secondary mb-3">
                      {node.hostname || node.id} • Seuils : CPU {node.cpuThreshold}% • RAM{' '}
                      {node.ramThreshold}% • Latence {node.latencyThresholdMs}ms
                    </p>

                    {latest ? (
                      <>
                        <UsageBar
                          label="CPU"
                          value={latest.cpuUsage}
                          threshold={node.cpuThreshold}
                        />
                        <UsageBar
                          label="RAM"
                          value={latest.ramUsage}
                          threshold={node.ramThreshold}
                        />
                        <div className="d-flex justify-content-between small text-secondary">
                          <span>Latence HTTP</span>
                          <strong className="text-light">
                            {latest.latencyMs}ms{' '}
                            <span className="fw-normal text-secondary">
                              (seuil {node.latencyThresholdMs}ms)
                            </span>
                          </strong>
                        </div>
                      </>
                    ) : (
                      <p className="small text-secondary fst-italic mb-2">
                        Aucune métrique reçue depuis l&apos;ouverture...
                      </p>
                    )}

                    <CpuSparkline values={cpuSeries} threshold={node.cpuThreshold} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Alertes */}
      <section>
        <div className="d-flex flex-column flex-sm-row justify-content-between align-items-sm-center gap-2 mb-3">
          <h2 className="h5 fw-semibold text-light mb-0">
            Alertes ({filteredAlerts.length})
          </h2>

          <div className="btn-group" role="group" aria-label="Filtre alertes">
            {(
              [
                { key: 'ALL', label: 'Toutes' },
                { key: 'ACTIVE', label: `Actives (${activeAlertsCount})` },
                { key: 'RESOLVED', label: 'Résolues' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilter(tab.key)}
                className={`btn btn-sm ${
                  filter === tab.key ? 'btn-primary' : 'btn-outline-secondary text-light'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="d-flex flex-column gap-3">
          {filteredAlerts.length === 0 ? (
            <div className="card bg-dark text-secondary border-secondary-subtle">
              <div className="card-body text-center py-4">
                Aucune alerte dans cette catégorie.
              </div>
            </div>
          ) : (
            filteredAlerts.map((alert) => {
              const nodeLabel = nodeNameById[alert.nodeId] || alert.nodeId;
              const formattedDate = formatDateTime(alert.createdAt);

              return (
                <div
                  key={alert.id}
                  className="card bg-dark text-light border-secondary-subtle"
                >
                  <div className="card-body d-flex flex-column flex-sm-row justify-content-between align-items-sm-center gap-3">
                    <div>
                      <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
                        <span className="badge text-bg-warning">{alert.type}</span>
                        <span className="badge text-bg-secondary">{nodeLabel}</span>
                        <small
                          className={
                            alert.isResolved ? 'text-success fw-semibold' : 'text-warning fw-semibold'
                          }
                        >
                          {alert.isResolved ? 'Résolue' : 'Active'}
                        </small>
                        {formattedDate && (
                          <small className="text-secondary">{formattedDate}</small>
                        )}
                      </div>
                      <p className="mb-0 small text-light">{alert.message}</p>
                    </div>

                    {!alert.isResolved && (
                      <button
                        type="button"
                        onClick={() => handleResolveAlert(alert.id)}
                        className="btn btn-primary btn-sm shrink-0"
                      >
                        Résoudre
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </main>
  );
}