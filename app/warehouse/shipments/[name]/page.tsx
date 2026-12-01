import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { daysSince } from "@/lib/clock";
import { db, openBooking, cargoOf, wrCode, r2, shToUSA, toUSA, wrDir, shDir, dirLabel, SLI_SERVICES, SLI_PAYMENTS } from "@/lib/wh-store";
import { currentUser } from "@/lib/users";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { NotifyForm } from "@/components/notify";
import { saveBooking, notifyShipmentEmail, reopenShipment, loadReceipts, fixAndLoad } from "@/lib/wh-actions";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

type SP = Promise<Record<string, string | undefined>>;
const sel = "h-9 w-full rounded-md border bg-white px-2 text-sm";
const lnk = "inline-flex h-9 items-center rounded-md border border-zinc-300 bg-white px-3 text-sm font-medium hover:bg-zinc-100";
const F = ({ label, children, span }: { label: string; children: ReactNode; span?: string }) => <label className={`grid gap-1 text-xs font-medium text-zinc-600 ${span ?? ""}`}>{label}{children}</label>;
const YN = ({ name, v }: { name: string; v: string }) => <select name={name} defaultValue={v} className={sel}><option>NO</option><option>YES</option></select>;

export default async function Page({ params, searchParams }: { params: Promise<{ name: string }>; searchParams: SP }) {
  const name = decodeURIComponent((await params).name);
  const q = await searchParams;
  const sh = db.shipments.find((x) => x.name === name);
  if (!sh) notFound();
  const b = openBooking(sh), c = cargoOf(name), air = sh.ship === "Air", usa = shToUSA(sh), base = `/warehouse/shipments/${encodeURIComponent(name)}`;
  const byCust = new Map<number, { no: number; name: string; wrs: Set<string>; pieces: number; lbs: number }>();
  for (const { w, p } of c.rows) { const e = byCust.get(w.cust) ?? { no: w.cust, name: w.customer, wrs: new Set<string>(), pieces: 0, lbs: 0 }; e.wrs.add(wrCode(w)); e.pieces++; e.lbs = r2(e.lbs + p.lbs); byCust.set(w.cust, e); }
  const poe = [...byCust.values()].map((e) => ({ ...e, wrs: [...e.wrs] })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <main className="mx-auto max-w-5xl px-4 py-6">
      <Link href="/warehouse/shipments" className="text-sm text-brand underline">All shipments</Link>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <h1>{name} <span className="text-base font-normal text-zinc-600">· {sh.ship} · {usa ? "Haiti → Miami" : "Miami → Haiti"} · Cargo ID {sh.cargoId}{sh.shipped ? ` · shipped ${sh.shipped}` : ""}</span></h1>
        <div className="flex flex-wrap gap-2">
          <Link href={`${base}/bol`} className={lnk}>Bill of Lading</Link>
          <Link href={`${base}/sli`} className={lnk}>Letter of Instruction</Link>
          <Link href={`${base}/cargo`} className={lnk}>Cargo list</Link>
          {sh.shipped && (await currentUser())?.admin && <form><ConfirmSubmit formAction={reopenShipment.bind(null, name)} message={`Reopen ${name}? Use this only for a cargo shipped by mistake. Customers already told "in transit" keep that e-mail.`} className="!bg-white !text-zinc-800 border border-zinc-300">Reopen (shipped by mistake)</ConfirmSubmit></form>}
          {sh.shipped && <NotifyForm action={notifyShipmentEmail.bind(null, name)} className={`${lnk} !border-brand !bg-brand !text-white`} title="Sends the e-mail and the WhatsApp message to the customer" />}
        </div>
      </div>
      {q.err && <p role="alert" className="mt-2 text-sm font-medium text-red-700">{q.err}</p>}
      {q.ok && <p className="mt-2 text-sm font-medium text-green-700">{q.ok}</p>}
      <p className="mt-1 text-sm text-zinc-600">{c.rows.length} piece{c.rows.length === 1 ? "" : "s"} loaded on {c.pallets.length} pallet{c.pallets.length === 1 ? "" : "s"} · {c.lbs} lb ({c.kg} kg) · {c.cuft} cuft. Save the booking, then open a document: it prints what is saved here.</p>

      {!sh.shipped && (() => {
        const loaded = new Set(db.loads.map((l) => l.no)), fits = (w: (typeof db.wrs)[number]) => w.ship === sh.ship && wrDir(w) === shDir(sh);
        const waiting = db.wrs.filter((w) => w.pieces.length > 0 && fits(w) && w.pieces.some((p) => !loaded.has(p.no)));
        // Every recent receipt that is NOT in the list (90 days, estimates too), with the reason and, when it can be fixed from here, a button.
        const onShipped = (w: (typeof db.wrs)[number]) => db.loads.some((l) => l.wr === w.id && db.shipments.find((x) => x.name === l.shipment)?.shipped);
        const otherOpen = (w: (typeof db.wrs)[number]) => [...new Set(db.loads.filter((l) => l.wr === w.id && l.shipment !== name && !db.shipments.find((x) => x.name === l.shipment)?.shipped).map((l) => l.shipment))];
        const why = (w: (typeof db.wrs)[number]): { r: string; fix?: "ship" | "move" } | null => {
          if (!w.pieces.length) return { r: "it has no pieces yet: open it and add its pieces (boxes) first" };
          if (w.ship !== sh.ship) return { r: `it is ${w.ship} and this cargo is ${sh.ship}`, ...(!db.loads.some((l) => l.wr === w.id) && !w.invoice && { fix: "ship" as const }) };
          if (wrDir(w) !== shDir(sh)) return { r: `its destination is ${w.dest || "?"}: it goes ${dirLabel(wrDir(w))} and this cargo goes ${dirLabel(shDir(sh))} (change the destination in Receipt details, or use a ${dirLabel(wrDir(w))} cargo)` };
          if (!w.pieces.some((p) => !loaded.has(p.no))) { const o = otherOpen(w); return o.length ? { r: `its pieces are on ${o.join(", ")} (not shipped yet)`, fix: "move" as const } : db.loads.some((l) => l.wr === w.id && l.shipment === name) ? null : { r: "its pieces are on a cargo that already left" }; }
          return null;
        };
        const hidden = db.wrs.filter((w) => !waiting.includes(w) && daysSince(w.date) <= 90 && !onShipped(w)).sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 60).map((w) => ({ w, ...why(w) })).filter((x): x is { w: (typeof db.wrs)[number]; r: string; fix?: "ship" | "move" } => !!x.r);
        return (
          <section className="mt-4 rounded-lg border p-3">
            <h2 className="font-bold">Add receipts to this cargo</h2>
            <p className="text-xs text-zinc-600">Every piece of the receipts you tick goes on this {air ? "flight" : "vessel"} at once (no need to scan each piece). Only {sh.ship} receipts going {dirLabel(shDir(sh)).replace(/->/g, "→")} are listed.</p>
            <form action={loadReceipts} className="mt-2 grid gap-2">
              <input type="hidden" name="shipment" value={name} />
              {waiting.length === 0 ? <p className="text-sm text-zinc-600">No {sh.ship} receipt is waiting for a cargo.</p> : (
                <div className="max-h-56 overflow-auto rounded border border-zinc-200">
                  {waiting.map((w) => <label key={w.id} className="flex cursor-pointer items-center gap-2 border-b border-zinc-100 px-2 py-1 text-sm hover:bg-zinc-50"><input type="checkbox" name="wr" value={w.id} /> <b>{wrCode(w)}</b> <span className="text-zinc-600">{w.customer}</span> <span className="ml-auto text-xs text-zinc-500">{w.pieces.filter((p) => !db.loads.some((l) => l.no === p.no)).length} piece(s)</span></label>)}
                </div>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-xs font-medium text-zinc-600">Pallet / container<Input name="pallet" defaultValue="P1" className="w-32" /></label>
                <label className="grid gap-1 text-xs font-medium text-zinc-600">Or type receipt numbers<Input name="wrs" placeholder="JPF-11028, JPF-11029" className="w-64" /></label>
                <Button type="submit">Add to this cargo</Button>
              </div>
            </form>
            {hidden.length > 0 && (
              <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
                <div className="font-semibold">Receipts of the last 90 days that are NOT in the list above ({hidden.length}), and why</div>
                <ul className="mt-1 grid gap-1">{hidden.map(({ w, r, fix }) => (
                  <li key={w.id} className="flex flex-wrap items-center gap-2"><Link href={`/warehouse/receipts/${w.id}`} className="font-bold text-brand underline">{wrCode(w)}</Link> <span>{w.customer}{w.estimate ? " (estimate)" : ""}: {r}.</span>
                    {fix && <form action={fixAndLoad.bind(null, name, w.id, fix)}><button className="rounded bg-brand px-2 py-0.5 font-medium text-white">{fix === "move" ? "Move it to this cargo" : `Change it to ${sh.ship} and add it`}</button></form>}</li>))}</ul>
              </div>
            )}
          </section>
        );
      })()}

      <section className="mt-4 rounded-lg border p-3">
        <h2 className="font-bold">Proof of export</h2>
        <p className="text-xs text-zinc-600">One document per customer: their own Long Form Bill of Lading with only their receipts and pieces on this {air ? "flight" : "vessel"}. Give it to a customer who needs to prove that everything delivered to JP&apos;s for them was exported. Fill in the booking below first (AWB / booking number, carrier, flight or sailing date).</p>
        {poe.length === 0 ? <p className="mt-2 text-sm text-zinc-600">Nothing is loaded on this shipment yet.</p> : (
          <table className="mt-2 w-full text-left text-sm">
            <thead><tr>{["Customer", "Receipts", "Pieces", "Weight (lb)", ""].map((h) => <th key={h} className="px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
            <tbody>{poe.map((x) => (
              <tr key={x.no} className="border-b border-zinc-100">
                <td className="px-2 py-1">{x.name} <span className="text-xs text-zinc-500">#{x.no}</span></td><td className="px-2 py-1">{x.wrs.join(", ")}</td><td className="px-2 py-1">{x.pieces}</td><td className="px-2 py-1">{x.lbs}</td>
                <td className="px-2 py-1"><Link href={`${base}/poe/${x.no}`} className="text-brand underline">Proof of export</Link></td>
              </tr>))}</tbody>
          </table>
        )}
      </section>

      <form action={saveBooking} className="mt-4 grid gap-4">
        <input type="hidden" name="shipment" value={name} />
        <section className="rounded-lg border p-3">
          <h2 className="font-bold">Carrier and dates</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-4">
            <F label={air ? "Airline" : "Shipping line"}><Input name="line" defaultValue={b.line} /></F>
            <F label={air ? "Flight date" : "Sailing date"}><Input name="sailDate" type="date" defaultValue={b.sailDate} /></F>
            <F label="Origin"><Input name="origin" defaultValue={b.origin} /></F>
            <F label="Destination"><Input name="destination" defaultValue={b.destination} /></F>
            <F label={air ? "Flight / vessel" : "Vessel"}><Input name="vessel" defaultValue={b.vessel} /></F>
            <F label={air ? "Booking AWB" : "Booking number"}><Input name="awb" defaultValue={b.awb} /></F>
            <F label="Bill of lading number"><Input name="bol" defaultValue={b.bol} /></F>
            <F label="Freight payable at"><Input name="freightPayableAt" defaultValue={b.freightPayableAt} /></F>
            <F label="BL cost ($)"><Input name="blCost" type="number" step="0.01" min="0" defaultValue={b.blCost} /></F>
            <F label="Declared value ($)"><Input name="declared" type="number" step="0.01" min="0" defaultValue={b.declared} /></F>
          </div>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border p-3">
            <h2 className="font-bold">Shipper</h2>
            <div className="mt-2 grid gap-2">
              <F label="Name"><Input name="shipperName" defaultValue={b.shipperName} /></F>
              <F label="Address"><Input name="shipperAddress" defaultValue={b.shipperAddress} /></F>
              <F label="City, country"><Input name="shipperCity" defaultValue={b.shipperCity} /></F>
              <F label="Phone / email"><Input name="shipperContact" defaultValue={b.shipperContact} /></F>
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <h2 className="font-bold">Consignee</h2>
            <div className="mt-2 grid gap-2">
              <F label="Name"><Input name="consigneeName" defaultValue={b.consigneeName} /></F>
              <F label="Address"><Input name="consigneeAddress" defaultValue={b.consigneeAddress} /></F>
              <F label="City, country"><Input name="consigneeCity" defaultValue={b.consigneeCity} /></F>
              <F label="Phone / email"><Input name="consigneeContact" defaultValue={b.consigneeContact} /></F>
            </div>
          </div>
          <div className="rounded-lg border p-3 sm:col-span-2">
            <div className="grid gap-2 sm:grid-cols-3">
              <F label="Receiver"><Input name="receiver" defaultValue={b.receiver} /></F>
              <F label="Notify"><Input name="notify" defaultValue={b.notify} /></F>
              <F label="Notify phone / email"><Input name="notifyContact" defaultValue={b.notifyContact} /></F>
            </div>
          </div>
        </section>

        <section className="rounded-lg border p-3">
          <h2 className="font-bold">Cargo</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-4">
            <F label="Type of pieces"><Input name="pieceType" defaultValue={b.pieceType} /></F>
            <F label="Number of pieces (from the loaded pieces)"><Input value={c.rows.length} readOnly disabled /></F>
            <F label="Commodity" span="sm:col-span-2"><Input name="commodity" defaultValue={b.commodity} /></F>
            <F label="SED required"><YN name="sed" v={b.sed} /></F>
            <F label="Refrigeration required"><YN name="refrigeration" v={b.refrigeration} /></F>
            <F label="Hazardous material"><YN name="hazmat" v={b.hazmat} /></F>
            <F label="Print name (signature on the letter)"><Input name="signer" defaultValue={b.signer} /></F>
          </div>
          <h3 className="mt-4 text-sm font-semibold">Enclosed contents (Letter of Instruction)</h3>
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            {b.contents.map((l, i) => (
              <div key={i} className="grid grid-cols-[1fr_8rem] gap-2">
                <Input name={`cl_${i}`} defaultValue={l.label} placeholder="Description" aria-label={`Contents line ${i + 1}`} />
                <Input name={`cv_${i}`} type="number" step="0.01" min="0" defaultValue={l.value} className="text-right" aria-label={`Value of contents line ${i + 1}`} />
              </div>))}
          </div>
        </section>

        <section className="rounded-lg border p-3">
          <h2 className="font-bold">Pallets and containers</h2>
          {c.pallets.length === 0 ? <p className="mt-1 text-sm text-zinc-600">Nothing is loaded yet. Load pieces on Load pallet and the pallets appear here, with their weight.</p> : (
            <table className="mt-2 w-full text-left text-sm">
              <thead><tr>{["Pallet", "Type", "L (in)", "W (in)", "H (in)", "Pieces", "Weight (lb)"].map((h) => <th key={h} className="px-2 py-1 font-semibold">{h}</th>)}</tr></thead>
              <tbody>{c.pallets.map((p, i) => {
                const info = b.pallets[p] ?? { type: "PALLET", l: 0, w: 0, h: 0 }, mine = c.rows.filter((x) => x.l.pallet === p);
                return (
                  <tr key={p} className="border-b border-zinc-100">
                    <td className="px-2 py-1"><input type="hidden" name={`pn_${i}`} value={p} />{p}</td>
                    <td className="px-2 py-1"><Input name={`pt_${i}`} defaultValue={info.type} aria-label={`Type of ${p}`} /></td>
                    {(["l", "w", "h"] as const).map((k) => <td key={k} className="px-2 py-1"><Input name={`p${k}_${i}`} type="number" step="any" min="0" defaultValue={info[k]} className="w-20" aria-label={`${k.toUpperCase()} of ${p}`} /></td>)}
                    <td className="px-2 py-1">{mine.length}</td><td className="px-2 py-1">{Math.round(mine.reduce((a, x) => a + x.p.lbs, 0) * 100) / 100}</td>
                  </tr>);
              })}</tbody>
            </table>
          )}
        </section>

        <section className="rounded-lg border p-3">
          <h2 className="font-bold">Container and notes</h2>
          <div className="mt-2 grid gap-2 sm:grid-cols-4">
            <F label="Container size"><Input name="containerSize" defaultValue={b.containerSize} /></F>
            <F label="Spot date"><Input name="spotDate" type="date" defaultValue={b.spotDate} /></F>
            <F label="Spot time"><Input name="spotTime" type="time" defaultValue={b.spotTime} /></F>
            <F label="Container ID"><Input name="containerId" defaultValue={b.containerId} /></F>
            <F label="Seal #"><Input name="seal" defaultValue={b.seal} /></F>
            <F label="Container tag"><Input name="tag" defaultValue={b.tag} /></F>
            <F label="Actual arrival date"><Input name="arrivalDate" type="date" defaultValue={b.arrivalDate} /></F>
            <div className="sm:col-span-4"><F label="Destination notes"><Input name="notes" defaultValue={b.notes} /></F></div>
          </div>
        </section>
        <section className="rounded-lg border p-3">
          <h2 className="font-bold">Shipper&apos;s Letter of Instruction (form SLI)</h2>
          <p className="text-xs text-zinc-600">What the printed Letter of Instruction needs besides the shipper, consignee and cargo above.</p>
          <fieldset className="mt-2"><legend className="text-xs font-medium text-zinc-600">Freight service</legend>
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-sm">{SLI_SERVICES.map((s) => <label key={s} className="flex items-center gap-1.5"><input type="checkbox" name="services" value={s} defaultChecked={b.services?.includes(s)} /> {s}</label>)}</div>
          </fieldset>
          <div className="mt-3 grid gap-2 sm:grid-cols-4">
            <F label="Shipper account"><Input name="shipperAccount" defaultValue={b.shipperAccount} /></F>
            <F label="Shipper email" span="sm:col-span-2"><Input name="shipperEmail" type="email" defaultValue={b.shipperEmail} /></F>
            <F label="Airport of departure"><Input name="airportDep" defaultValue={b.airportDep} placeholder={usa ? "PAP" : "MIA"} /></F>
            <F label="Consignee account"><Input name="consigneeAccount" defaultValue={b.consigneeAccount} /></F>
            <F label="Consignee email" span="sm:col-span-2"><Input name="consigneeEmail" type="email" defaultValue={b.consigneeEmail} /></F>
            <F label="Airport of arrival"><Input name="airportArr" defaultValue={b.airportArr} placeholder={usa ? "MIA" : "PAP"} /></F>
            <F label="Payment (freight charges)"><select name="payment" defaultValue={b.payment ?? ""} className={sel}><option value="">Not set</option>{SLI_PAYMENTS.map((p) => <option key={p}>{p}</option>)}</select></F>
            <F label="Insure this shipment?"><select name="insure" defaultValue={b.insure ?? ""} className={sel}><option value="">Not set</option><option>Yes</option><option>No</option></select></F>
            <F label="Insured amount ($)"><Input name="insureAmount" type="number" step="0.01" min="0" defaultValue={b.insureAmount ?? 0} className="text-right" /></F>
            <F label="Quote number or Air Waybill number?"><select name="hasQuote" defaultValue={b.hasQuote ?? ""} className={sel}><option value="">Not set</option><option>Yes</option><option>No</option></select></F>
            <F label="24 hour emergency contact"><Input name="emergencyName" defaultValue={b.emergencyName} /></F>
            <F label="Emergency phone"><Input name="emergencyPhone" type="tel" defaultValue={b.emergencyPhone} /></F>
            <F label="Commercial invoice"><YN name="commercialInvoice" v={b.commercialInvoice ?? "NO"} /></F>
            <F label="Pharmaceuticals"><YN name="pharma" v={b.pharma ?? "NO"} /></F>
            <div className="sm:col-span-4"><F label="Special instructions"><Input name="special" defaultValue={b.special} /></F></div>
          </div>
        </section>
        <Button type="submit" className="w-40">Save booking</Button>
      </form>
    </main>
  );
}
