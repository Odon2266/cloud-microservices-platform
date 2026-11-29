'use client';

import { useEffect, useMemo, useState } from 'react';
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

function CpuSparkline({ values }: { values: number[] }) {
  if (values.length < 2) {
    return (
      <p className="small text-secondary mt-3 mb-0">
        En attente de mesures pour tracer la courbe...
      </p>
    );
  }

  const width = 320;
  const height = 60;
  const maxVal = Math.max(100, ...values);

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
        <span>Historique CPU</span>
        <span className="text-info fw-semibold">
          {values[values.length - 1]?.toFixed(1)}%
        </span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-100" style={{ height: '56px' }}>
        <polyline
          fill="none"
          stroke="#38bdf8"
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
  const [filter, setFilter] = useState<AlertFilter>('ALL');

  useEffect(() => {
    async function loadInitialData() {
      try {
        const [nodesRes, alertsRes] = await Promise.all([
          fetch(`${API_URL}/nodes`),
          fetch(`${API_URL}/alerts`),
        ]);
        if (nodesRes.ok) {
          setNodes(await nodesRes.json());
        }
        if (alertsRes.ok) {
          setAlerts(await alertsRes.json());
        }
      } catch (err) {
        console.error('Erreur chargement initial :', err);
      }
    }

    loadInitialData();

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
  }, []);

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

        <span
          className={`badge rounded-pill px-3 py-2 fs-6 ${
            connected ? 'text-bg-success' : 'text-bg-danger'
          }`}
        >
          {connected ? 'WS Connecté' : 'WS Déconnecté'}
        </span>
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

                    <CpuSparkline values={cpuSeries} />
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
                { key: 'ACTIVE', label: 'Actives' },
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