import React from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

const api = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
const statuses = ['SELLABLE', 'QUARANTINED', 'DAMAGED', 'EXPIRED'];

type Balance = {
  owner_id: string; owner: string; sku_id: string; sku_code: string; sku_name: string;
  unit: string; site: string; location_id: string; status: string;
  on_hand: number; reserved: number; available: number;
};
type Location = { id: string; kind: 'WAREHOUSE' | 'EXTERNAL'; name: string; site_id: string | null; site: string | null };
type User = { id: string; email: string; role: string };
type Shipment = { id: string; state: string; created_at: string; origin: string; destination: string; stops: { sequence: number; siteId: string; site: string }[]; lines: { id: string; skuId: string; skuCode: string; skuName: string; expectedQty: number }[] };
type Vehicle = { id: string; registration: string };
type Driver = { id: string; name: string };
type TripStop = { id: string; sequence: number; site: string; arrivedAt: string | null; departedAt: string | null };
type Trip = { id: string; state: string; registration: string; driver: string; shipment_id: string; shipment_state: string; stops: TripStop[] };
type ApiResponse<T> = { data: T; error?: { message?: string } };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${api}${path}`, init);
  const body = await response.json().catch(() => ({})) as ApiResponse<T>;
  if (!response.ok) throw new Error(body.error?.message ?? 'The request could not be completed.');
  return body.data;
}

function App() {
  const [balances, setBalances] = React.useState<Balance[]>([]);
  const [locations, setLocations] = React.useState<Location[]>([]);
  const [loadError, setLoadError] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [token, setToken] = React.useState('');
  const [user, setUser] = React.useState<User | null>(null);
  const [loginOpen, setLoginOpen] = React.useState(false);
  const [transferOpen, setTransferOpen] = React.useState(false);
  const [shipmentOpen, setShipmentOpen] = React.useState(false);
  const [shipments, setShipments] = React.useState<Shipment[]>([]);
  const [trips, setTrips] = React.useState<Trip[]>([]);
  const [vehicles, setVehicles] = React.useState<Vehicle[]>([]);
  const [drivers, setDrivers] = React.useState<Driver[]>([]);
  const [tripOpen, setTripOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [loginError, setLoginError] = React.useState('');
  const [transferError, setTransferError] = React.useState('');
  const [shipmentError, setShipmentError] = React.useState('');
  const [tripError, setTripError] = React.useState('');
  const [email, setEmail] = React.useState('admin@dockflow.local');
  const [password, setPassword] = React.useState('');
  const [idempotencyKey, setIdempotencyKey] = React.useState(() => crypto.randomUUID());
  const [transfer, setTransfer] = React.useState({
    ownerId: '', skuId: '', fromLocationId: '', toLocationId: '',
    fromStatus: 'SELLABLE', toStatus: 'SELLABLE', quantity: '1', reason: 'Internal transfer',
  });
  const [shipmentDraft, setShipmentDraft] = React.useState({ originSiteId: '', destinationSiteId: '', stops: [] as string[], lines: [{ skuId: '', expectedQty: '1' }] });
  const [tripDraft, setTripDraft] = React.useState({ shipmentId: '', truckId: '', driverId: '' });
  const loginDialog = React.useRef<HTMLDialogElement>(null);
  const transferDialog = React.useRef<HTMLDialogElement>(null);
  const shipmentDialog = React.useRef<HTMLDialogElement>(null);
  const tripDialog = React.useRef<HTMLDialogElement>(null);

  React.useEffect(() => {
    const dialog = loginDialog.current;
    if (loginOpen && dialog && !dialog.open) dialog.showModal();
    if (!loginOpen && dialog?.open) dialog.close();
  }, [loginOpen]);
  React.useEffect(() => {
    const dialog = transferDialog.current;
    if (transferOpen && dialog && !dialog.open) dialog.showModal();
    if (!transferOpen && dialog?.open) dialog.close();
  }, [transferOpen]);
  React.useEffect(() => {
    const dialog = shipmentDialog.current;
    if (shipmentOpen && dialog && !dialog.open) dialog.showModal();
    if (!shipmentOpen && dialog?.open) dialog.close();
  }, [shipmentOpen]);
  React.useEffect(() => {
    const dialog = tripDialog.current;
    if (tripOpen && dialog && !dialog.open) dialog.showModal();
    if (!tripOpen && dialog?.open) dialog.close();
  }, [tripOpen]);

  const refreshInventory = React.useCallback(async () => {
    setLoading(true);
    try {
      const [stock, places] = await Promise.all([
        request<Balance[]>('/api/v1/inventory/balances'),
        request<Location[]>('/api/v1/inventory/locations'),
      ]);
      setBalances(stock);
      setLocations(places);
      setLoadError('');
    } catch {
      setLoadError('Inventory is unavailable. Start PostgreSQL and the API, then refresh.');
    } finally {
      setLoading(false);
    }
  }, []);
  React.useEffect(() => { void refreshInventory(); }, [refreshInventory]);
  React.useEffect(() => {
    if (!token) { setShipments([]); setTrips([]); setVehicles([]); setDrivers([]); return; }
    const headers = { Authorization: `Bearer ${token}` };
    Promise.all([
      request<Shipment[]>('/api/v1/shipments', { headers }),
      request<Trip[]>('/api/v1/trips', { headers }),
      request<Vehicle[]>('/api/v1/trips/vehicles', { headers }),
      request<Driver[]>('/api/v1/trips/drivers', { headers }),
    ]).then(([shipmentRows, tripRows, vehicleRows, driverRows]) => {
      setShipments(shipmentRows); setTrips(tripRows); setVehicles(vehicleRows); setDrivers(driverRows); setTripError('');
    }).catch((error) => setTripError(error instanceof Error ? error.message : 'Could not load logistics data.'));
  }, [token]);

  const total = balances.reduce((sum, balance) => sum + balance.on_hand, 0);
  const skus = [...new Map(balances.map((balance) => [balance.sku_id, balance])).values()];
  const locationLabel = (place: Location) => place.kind === 'EXTERNAL' ? `External · ${place.name}` : `${place.site} · ${place.name}`;
  const sites = [...new Map(locations.filter((place) => place.kind === 'WAREHOUSE').map((place) => [place.site_id, { id: place.site_id!, name: place.site! }])).values()];

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setLoginError('');
    try {
      const result = await request<{ token: string; user: User }>('/api/v1/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      });
      setToken(result.token);
      setUser(result.user);
      setPassword('');
      setLoginOpen(false);
      setMessage(`Signed in as ${result.user.email}`);
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function postTransfer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setTransferError('');
    try {
      const result = await request<{ id: string }>('/api/v1/inventory/transfers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ ...transfer, quantity: Number(transfer.quantity) }),
      });
      setTransferOpen(false);
      setMessage(`Transfer ${result.id.slice(0, 8)} posted. Balances updated.`);
      setIdempotencyKey(crypto.randomUUID());
      await refreshInventory();
    } catch (error) {
      setTransferError(error instanceof Error ? error.message : 'Transfer failed.');
    } finally {
      setBusy(false);
    }
  }

  async function createShipment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setShipmentError('');
    try {
      await request('/api/v1/shipments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ ownerId: balances[0]?.owner_id, originSiteId: shipmentDraft.originSiteId, destinationSiteId: shipmentDraft.destinationSiteId, stops: shipmentDraft.stops, lines: shipmentDraft.lines.map((line) => ({ skuId: line.skuId, expectedQty: Number(line.expectedQty) })) }),
      });
      setShipmentOpen(false);
      setMessage('Shipment created. Reserve it when you’re ready.');
      setIdempotencyKey(crypto.randomUUID());
      const updated = await request<Shipment[]>('/api/v1/shipments', { headers: { Authorization: `Bearer ${token}` } });
      setShipments(updated);
    } catch (error) {
      setShipmentError(error instanceof Error ? error.message : 'Shipment could not be created.');
    } finally {
      setBusy(false);
    }
  }

  async function shipmentCommand(shipmentId: string, action: 'reserve' | 'cancel') {
    setBusy(true);
    setShipmentError('');
    try {
      await request(`/api/v1/shipments/${shipmentId}/${action}`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() },
      });
      const updated = await request<Shipment[]>('/api/v1/shipments', { headers: { Authorization: `Bearer ${token}` } });
      setShipments(updated);
      await refreshInventory();
      setMessage(action === 'reserve' ? 'Stock reserved for the shipment.' : 'Shipment canceled and reservations released.');
    } catch (error) {
      setShipmentError(error instanceof Error ? error.message : 'Shipment action failed.');
    } finally {
      setBusy(false);
    }
  }

  async function refreshTrips() {
    const headers = { Authorization: `Bearer ${token}` };
    const [shipmentRows, tripRows] = await Promise.all([
      request<Shipment[]>('/api/v1/shipments', { headers }),
      request<Trip[]>('/api/v1/trips', { headers }),
    ]);
    setShipments(shipmentRows);
    setTrips(tripRows);
  }

  async function createTrip(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setTripError('');
    try {
      await request('/api/v1/trips', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(tripDraft),
      });
      setTripOpen(false);
      setIdempotencyKey(crypto.randomUUID());
      await refreshTrips();
      setMessage('Trip assigned. The shipment route is now an ordered trip route.');
    } catch (error) {
      setTripError(error instanceof Error ? error.message : 'Trip could not be assigned.');
    } finally {
      setBusy(false);
    }
  }

  async function updateTrip(path: string, message: string) {
    setBusy(true);
    setTripError('');
    try {
      await request(path, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': crypto.randomUUID() } });
      await refreshTrips();
      setMessage(message);
    } catch (error) {
      setTripError(error instanceof Error ? error.message : 'Trip update failed.');
    } finally {
      setBusy(false);
    }
  }

  return <main>
    <header>
      <div className="brand"><span className="mark">D</span><span>DockFlow</span></div>
      <div className="header-actions">
        <span className="live"><i /> Control Tower</span>
        {user ? <><span className="signed-in">{user.email}</span><button className="quiet-button" onClick={() => { setUser(null); setToken(''); setMessage('Signed out.'); }}>Sign out</button></> : <button className="sign-in-button" onClick={() => setLoginOpen(true)}>Sign in</button>}
      </div>
    </header>
    <section className="intro"><div><p className="eyebrow">OPERATIONS / OVERVIEW</p><h1>Good morning, team.</h1><p className="sub">A clear view of what’s moving across your network.</p></div><div className="intro-actions">{user && ['admin', 'operator'].includes(user.role) && <><button onClick={() => { setShipmentError(''); setShipmentOpen(true); }}>＋ <span>New shipment</span></button><button className="primary-button" onClick={() => { setTransferError(''); setTransferOpen(true); }}>＋ <span>Post transfer</span></button></>}<button onClick={() => void refreshInventory()}>↻ <span>Refresh</span></button></div></section>
    {message && <div className="toast" role="status"><span>{message}</span><button aria-label="Dismiss message" onClick={() => setMessage('')}>×</button></div>}
    <section className="metrics"><article><span className="metric-label">Total units on hand</span><strong>{total.toLocaleString()}</strong><small>Across {new Set(balances.map((b) => b.site)).size} warehouse sites</small></article><article><span className="metric-label">Active shipments</span><strong>{user ? shipments.filter((shipment) => ['PLANNED', 'ALLOCATED', 'SHIPPED'].includes(shipment.state)).length : '—'}</strong><small>{user ? 'Planned and in progress' : 'Sign in to view shipments'}</small></article><article><span className="metric-label">Low stock alerts</span><strong>—</strong><small>Reorder thresholds are next</small></article></section>
    <section className="panel"><div className="panel-head"><div><p className="eyebrow">INVENTORY</p><h2>Stock by warehouse</h2></div><span className="count">{balances.length} balances</span></div>
      {loadError ? <p className="notice">{loadError}</p> : <div className="table-wrap"><table><thead><tr><th>SKU</th><th>Warehouse</th><th>Status</th><th>On hand</th><th>Reserved</th><th>Available</th></tr></thead><tbody>{balances.map((b) => <tr key={`${b.sku_code}-${b.site}-${b.status}`}><td><b>{b.sku_code}</b><span className="secondary">{b.sku_name}</span></td><td>{b.site}</td><td><span className="badge">{b.status.toLowerCase()}</span></td><td>{b.on_hand.toLocaleString()} <span className="secondary inline">{b.unit}</span></td><td>{b.reserved.toLocaleString()}</td><td className="available">{b.available.toLocaleString()}</td></tr>)}</tbody></table>{loading ? <p className="empty">Loading inventory…</p> : !balances.length && <p className="empty">No inventory found. Run the seed command to add sample stock.</p>}</div>}
    </section>
    <section className="panel shipment-panel"><div className="panel-head"><div><p className="eyebrow">LOGISTICS</p><h2>Shipments</h2></div><span className="count">{user ? `${shipments.length} total` : 'Sign in required'}</span></div>
      {shipmentError && <p className="notice" role="alert">{shipmentError}</p>}
      {!user ? <p className="empty">Sign in to plan shipments and reserve stock.</p> : shipments.length === 0 ? <p className="empty">No shipments yet. Create one to allocate inventory.</p> : <div className="table-wrap"><table><thead><tr><th>Shipment</th><th>Route</th><th>Manifest</th><th>Status</th><th>Actions</th></tr></thead><tbody>{shipments.map((shipment) => <tr key={shipment.id}><td><b>#{shipment.id.slice(0, 8).toUpperCase()}</b><span className="secondary">{new Date(shipment.created_at).toLocaleDateString()}</span></td><td><span className="route-sequence">{[shipment.origin, ...shipment.stops.map((stop) => stop.site), shipment.destination].join(' → ')}</span></td><td>{shipment.lines.map((line) => `${line.skuCode} × ${line.expectedQty}`).join(', ')}</td><td><span className={`state-badge ${shipment.state.toLowerCase()}`}>{shipment.state.toLowerCase()}</span></td><td className="actions-cell">{shipment.state === 'PLANNED' && <button disabled={busy} onClick={() => void shipmentCommand(shipment.id, 'reserve')}>Reserve</button>}{shipment.state === 'ALLOCATED' && !trips.some((trip) => trip.shipment_id === shipment.id) && <button disabled={busy} onClick={() => { setTripDraft({ shipmentId: shipment.id, truckId: '', driverId: '' }); setTripError(''); setTripOpen(true); }}>Assign trip</button>}{['PLANNED', 'ALLOCATED'].includes(shipment.state) && <button disabled={busy} onClick={() => void shipmentCommand(shipment.id, 'cancel')}>Cancel</button>}</td></tr>)}</tbody></table></div>}
    </section>
    <section className="panel trip-panel"><div className="panel-head"><div><p className="eyebrow">FLEET / ROUTES</p><h2>Trips</h2></div><span className="count">{user ? `${trips.length} assigned` : 'Sign in required'}</span></div>
      {tripError && <p className="notice" role="alert">{tripError}</p>}
      {!user ? <p className="empty">Sign in to assign vehicles and drivers to allocated shipments.</p> : trips.length === 0 ? <p className="empty">No trips assigned yet. Reserve a shipment, then assign its route.</p> : <div className="trip-list">{trips.map((trip) => {
        const currentStop = trip.stops.find((stop) => !stop.departedAt);
        return <article className="trip-card" key={trip.id}><div className="trip-card-head"><div><p className="eyebrow">TRIP #{trip.id.slice(0, 8).toUpperCase()}</p><h3>{trip.registration}<span> · {trip.driver}</span></h3></div><span className={`state-badge ${trip.state.toLowerCase()}`}>{trip.state.toLowerCase()}</span></div><p className="trip-shipment">Shipment #{trip.shipment_id.slice(0, 8).toUpperCase()} · {trip.shipment_state.toLowerCase()}</p><div className="trip-stops">{trip.stops.map((stop) => <div className="trip-stop" key={stop.id}><span className={`trip-stop-dot ${stop.departedAt ? 'done' : stop.arrivedAt ? 'current' : ''}`}>{stop.sequence}</span><span>{stop.site}</span>{stop.arrivedAt && <small>{stop.departedAt ? 'Departed' : 'Arrived'}</small>}</div>)}</div><div className="trip-actions">{trip.state === 'ASSIGNED' && <button disabled={busy || trip.shipment_state !== 'SHIPPED'} onClick={() => void updateTrip(`/api/v1/trips/${trip.id}/start`, 'Trip started.')}>{trip.shipment_state === 'SHIPPED' ? 'Start trip' : 'Start after dispatch'}</button>}{trip.state === 'ACTIVE' && currentStop && <button disabled={busy} onClick={() => void updateTrip(`/api/v1/trips/stops/${currentStop.id}/${currentStop.arrivedAt ? 'depart' : 'arrive'}`, currentStop.arrivedAt ? `Departed ${currentStop.site}.` : `Arrived at ${currentStop.site}.`)}>{currentStop.arrivedAt ? `Depart ${currentStop.site}` : `Arrive at ${currentStop.site}`}</button>}</div></article>;
      })}</div>}
    </section>
    <footer><span>DockFlow</span><span>Seed data · Development environment</span></footer>

    <dialog ref={loginDialog} className="dialog" aria-labelledby="login-title" onCancel={() => setLoginOpen(false)}>
      <form onSubmit={signIn}>
        <div className="dialog-head"><div><p className="eyebrow">ACCOUNT</p><h2 id="login-title">Sign in to DockFlow</h2></div><button type="button" className="close-button" aria-label="Close sign in" onClick={() => setLoginOpen(false)}>×</button></div>
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {loginError && <p className="form-error" role="alert">{loginError}</p>}
        <button className="primary-button submit-button" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="form-hint">Use the admin email and password configured in your local <code>.env</code>.</p>
      </form>
    </dialog>

    <dialog ref={transferDialog} className="dialog transfer-dialog" aria-labelledby="transfer-title" onCancel={() => setTransferOpen(false)}>
      <form onSubmit={postTransfer}>
        <div className="dialog-head"><div><p className="eyebrow">INVENTORY / LEDGER</p><h2 id="transfer-title">Post a stock transfer</h2></div><button type="button" className="close-button" aria-label="Close transfer form" onClick={() => setTransferOpen(false)}>×</button></div>
        <label>SKU<select required value={transfer.skuId} onChange={(event) => { const sku = skus.find((item) => item.sku_id === event.target.value); setTransfer({ ...transfer, skuId: event.target.value, ownerId: sku?.owner_id ?? '' }); }}><option value="">Choose an SKU</option>{skus.map((sku) => <option key={sku.sku_id} value={sku.sku_id}>{sku.sku_code} · {sku.sku_name}</option>)}</select></label>
        <div className="form-grid"><label>From location<select required value={transfer.fromLocationId} onChange={(event) => setTransfer({ ...transfer, fromLocationId: event.target.value })}><option value="">Choose source</option>{locations.map((place) => <option key={place.id} value={place.id}>{locationLabel(place)}</option>)}</select></label><label>From status<select value={transfer.fromStatus} onChange={(event) => setTransfer({ ...transfer, fromStatus: event.target.value })}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label></div>
        <div className="form-grid"><label>To location<select required value={transfer.toLocationId} onChange={(event) => setTransfer({ ...transfer, toLocationId: event.target.value })}><option value="">Choose destination</option>{locations.map((place) => <option key={place.id} value={place.id}>{locationLabel(place)}</option>)}</select></label><label>To status<select value={transfer.toStatus} onChange={(event) => setTransfer({ ...transfer, toStatus: event.target.value })}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label></div>
        <div className="form-grid"><label>Quantity<input type="number" min="1" step="1" required value={transfer.quantity} onChange={(event) => setTransfer({ ...transfer, quantity: event.target.value })} /></label><label>Reason<input required minLength={3} maxLength={100} value={transfer.reason} onChange={(event) => setTransfer({ ...transfer, reason: event.target.value })} /></label></div>
        <p className="form-hint">The source must have enough available stock. The ledger and balances update together.</p>
        {transferError && <p className="form-error" role="alert">{transferError}</p>}
        <div className="dialog-actions"><button type="button" onClick={() => setTransferOpen(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? 'Posting…' : 'Post transfer'}</button></div>
      </form>
    </dialog>

    <dialog ref={shipmentDialog} className="dialog transfer-dialog" aria-labelledby="shipment-title" onCancel={() => setShipmentOpen(false)}>
      <form onSubmit={createShipment}>
        <div className="dialog-head"><div><p className="eyebrow">LOGISTICS / PLANNING</p><h2 id="shipment-title">Create shipment</h2></div><button type="button" className="close-button" aria-label="Close shipment form" onClick={() => setShipmentOpen(false)}>×</button></div>
        <div className="form-grid"><label>Origin<select required value={shipmentDraft.originSiteId} onChange={(event) => { const originSiteId = event.target.value; setShipmentDraft({ ...shipmentDraft, originSiteId, stops: shipmentDraft.stops.filter((stop) => stop !== originSiteId && stop !== shipmentDraft.destinationSiteId) }); }}><option value="">Choose origin</option>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label><label>Destination<select required value={shipmentDraft.destinationSiteId} onChange={(event) => { const destinationSiteId = event.target.value; setShipmentDraft({ ...shipmentDraft, destinationSiteId, stops: shipmentDraft.stops.filter((stop) => stop !== destinationSiteId && stop !== shipmentDraft.originSiteId) }); }}><option value="">Choose destination</option>{sites.filter((site) => site.id !== shipmentDraft.originSiteId).map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label></div>
        <div className="route-editor-head"><div><b>Route stops</b><span className="secondary">Optional stops between origin and destination</span></div><button type="button" disabled={shipmentDraft.stops.length >= 20} onClick={() => setShipmentDraft({ ...shipmentDraft, stops: [...shipmentDraft.stops, ''] })}>＋ Add stop</button></div>
        {shipmentDraft.stops.map((stopId, index) => <div className="route-stop-row" key={index}><span className="route-stop-number">{index + 1}</span><label><span className="sr-only">Route stop {index + 1}</span><select required value={stopId} onChange={(event) => setShipmentDraft({ ...shipmentDraft, stops: shipmentDraft.stops.map((item, i) => i === index ? event.target.value : item) })}><option value="">Choose stop {index + 1}</option>{sites.filter((site) => site.id !== shipmentDraft.originSiteId && site.id !== shipmentDraft.destinationSiteId && (site.id === stopId || !shipmentDraft.stops.includes(site.id))).map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label><div className="route-stop-actions"><button type="button" aria-label={`Move stop ${index + 1} up`} disabled={index === 0} onClick={() => { const stops = [...shipmentDraft.stops]; [stops[index - 1], stops[index]] = [stops[index], stops[index - 1]]; setShipmentDraft({ ...shipmentDraft, stops }); }}>↑</button><button type="button" aria-label={`Move stop ${index + 1} down`} disabled={index === shipmentDraft.stops.length - 1} onClick={() => { const stops = [...shipmentDraft.stops]; [stops[index + 1], stops[index]] = [stops[index], stops[index + 1]]; setShipmentDraft({ ...shipmentDraft, stops }); }}>↓</button><button type="button" aria-label={`Remove stop ${index + 1}`} onClick={() => setShipmentDraft({ ...shipmentDraft, stops: shipmentDraft.stops.filter((_, i) => i !== index) })}>×</button></div></div>)}
        {shipmentDraft.originSiteId && shipmentDraft.destinationSiteId && <p className="route-preview">Route: {[sites.find((site) => site.id === shipmentDraft.originSiteId)?.name, ...shipmentDraft.stops.map((id) => sites.find((site) => site.id === id)?.name ?? 'Choose stop'), sites.find((site) => site.id === shipmentDraft.destinationSiteId)?.name].filter(Boolean).join(' → ')}</p>}
        <div className="manifest-head"><b>Shipment lines</b><button type="button" onClick={() => setShipmentDraft({ ...shipmentDraft, lines: [...shipmentDraft.lines, { skuId: '', expectedQty: '1' }] })}>＋ Add SKU</button></div>
        {shipmentDraft.lines.map((line, index) => <div className="manifest-line" key={index}><label>SKU<select required value={line.skuId} onChange={(event) => setShipmentDraft({ ...shipmentDraft, lines: shipmentDraft.lines.map((item, i) => i === index ? { ...item, skuId: event.target.value } : item) })}><option value="">Choose SKU</option>{skus.map((sku) => <option key={sku.sku_id} value={sku.sku_id}>{sku.sku_code} · {sku.sku_name}</option>)}</select></label><label>Qty<input type="number" min="1" step="1" required value={line.expectedQty} onChange={(event) => setShipmentDraft({ ...shipmentDraft, lines: shipmentDraft.lines.map((item, i) => i === index ? { ...item, expectedQty: event.target.value } : item) })} /></label>{shipmentDraft.lines.length > 1 && <button type="button" className="remove-line" aria-label="Remove SKU line" onClick={() => setShipmentDraft({ ...shipmentDraft, lines: shipmentDraft.lines.filter((_, i) => i !== index) })}>×</button>}</div>)}
        <p className="form-hint">Creating the shipment does not move stock. Reserve it from the shipment list after creation.</p>
        {shipmentError && <p className="form-error" role="alert">{shipmentError}</p>}
        <div className="dialog-actions"><button type="button" onClick={() => setShipmentOpen(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? 'Creating…' : 'Create shipment'}</button></div>
      </form>
    </dialog>

    <dialog ref={tripDialog} className="dialog" aria-labelledby="trip-title" onCancel={() => setTripOpen(false)}>
      <form onSubmit={createTrip}>
        <div className="dialog-head"><div><p className="eyebrow">FLEET / ASSIGNMENT</p><h2 id="trip-title">Assign trip</h2></div><button type="button" className="close-button" aria-label="Close trip form" onClick={() => setTripOpen(false)}>×</button></div>
        <label>Shipment<select required value={tripDraft.shipmentId} onChange={(event) => setTripDraft({ ...tripDraft, shipmentId: event.target.value })}><option value="">Choose shipment</option>{shipments.filter((shipment) => shipment.state === 'ALLOCATED' && !trips.some((trip) => trip.shipment_id === shipment.id)).map((shipment) => <option key={shipment.id} value={shipment.id}>#{shipment.id.slice(0, 8).toUpperCase()} · {shipment.origin} to {shipment.destination}</option>)}</select></label>
        <label>Truck<select required value={tripDraft.truckId} onChange={(event) => setTripDraft({ ...tripDraft, truckId: event.target.value })}><option value="">Choose truck</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.registration}</option>)}</select></label>
        <label>Driver<select required value={tripDraft.driverId} onChange={(event) => setTripDraft({ ...tripDraft, driverId: event.target.value })}><option value="">Choose driver</option>{drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label>
        <p className="form-hint">The trip route copies the shipment’s origin, ordered intermediate stops, and destination.</p>
        {tripError && <p className="form-error" role="alert">{tripError}</p>}
        <div className="dialog-actions"><button type="button" onClick={() => setTripOpen(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? 'Assigning…' : 'Assign trip'}</button></div>
      </form>
    </dialog>
  </main>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
