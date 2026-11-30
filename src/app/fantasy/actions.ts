"use server";

import { cookies } from "next/headers";
import { revalidatePath, revalidateTag } from "next/cache";
import { COOKIE_FANTASY, cargarLiga, db, hashPin, hashSesion, leerConfig, nombreCorto, esFotoGuardada, fotoAStorage, nuevaSesion, misEspias, pinOk, quienSoy, silencio, TAG_DATOS, marcarCambioFantasy } from "@/lib/fantasy/datos";

/** Tras cualquier cambio: borra el cálculo en memoria y la caché de datos del juego */
async function refrescarJuego() { revalidateTag(TAG_DATOS); await marcarCambioFantasy().catch(() => {}); }
import { REACCIONES } from "@/lib/fantasy/estilo";
import { randomBytes } from "crypto";
import { COSTE_ESPIA, MAX_POR_EQUIPO, PRESUPUESTO, type Comodin } from "@/lib/fantasy/motor";

type R = { ok?: boolean; error?: string };
export type Avatar = { emoji?: string | null; color?: string | null; foto?: string | null };
/** Emoji corto, color #rrggbb y foto JPEG/PNG/WebP pequeña (ya reducida en el móvil) */
function avatarValido(a?: Avatar) {
  if (!a) return {};
  const emoji = a.emoji && [...a.emoji].length <= 4 && !/[<>]/.test(a.emoji) ? a.emoji : null;
  const color = a.color && /^#[0-9a-f]{6}$/i.test(a.color) ? a.color : null;
  const foto = a.foto && ((/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(a.foto) && a.foto.length < 90_000) || esFotoGuardada(a.foto)) ? a.foto : null;
  return { emoji, color, foto };
}
/** Igual, pero la foto nueva se sube al almacenamiento y se guarda solo su dirección */
async function avatarGuardable(a?: Avatar) {
  const v = avatarValido(a);
  return "foto" in v ? { ...v, foto: (await fotoAStorage(v.foto)) ?? null } : v;
}
const limpiar = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const aliasValido = (a: string) => a.length >= 3 && a.length <= 30;
const guardarCookie = async (t: string) => (await cookies()).set(COOKIE_FANTASY, t, { path: "/", httpOnly: true, sameSite: "lax", secure: true, maxAge: 60 * 60 * 24 * 365 });

async function aliasLibre(alias: string, excepto?: string) {
  const { data } = await db().from("fantasy_participantes").select("id").ilike("alias", alias.replace(/[%_]/g, "\\$&"));
  return !(data ?? []).some((x) => x.id !== excepto);
}

/** Staff con cuenta: solo elige el nombre de su equipo */
export async function unirseStaff(alias: string, avatar?: Avatar, nombreReal?: string): Promise<R> {
  const q = await quienSoy();
  if (!q.perfil) return { error: "Tienes que entrar con tu cuenta del club." };
  if (!q.acceso) return { error: "El fantasy aún no está abierto." };
  if (q.participante) return { ok: true };
  const a = limpiar(alias, 30);
  if (!aliasValido(a)) return { error: "El nombre del equipo debe tener entre 3 y 30 letras." };
  if (!(await aliasLibre(a))) return { error: "Ese nombre de equipo ya existe. Elige otro." };
  const guardado = q.perfil.nombre && !q.perfil.nombre.includes("@") ? q.perfil.nombre.trim() : "";
  const nombre = limpiar(nombreReal, 60) || guardado;
  if (nombre.split(" ").filter(Boolean).length < 2) return { error: "Pon tu nombre y apellido." };
  // Si en la app no teníamos su nombre, se guarda también en su perfil
  if (!guardado) await db().from("perfiles").update({ nombre }).eq("id", q.perfil.id);
  const { error } = await db().from("fantasy_participantes").insert({ perfil_id: q.perfil.id, alias: a, nombre, mostrar: nombreCorto(nombre), ...(await avatarGuardable(avatar)) });
  if (error) return { error: error.message };
  await refrescarJuego(); revalidatePath("/fantasy");
  return { ok: true };
}

/** Registro sin cuenta (jugadores, familias, socios) */
export async function registrar(d: { alias: string; nombre: string; contacto: string; pin: string } & Avatar): Promise<R> {
  const config = await leerConfig();
  if (!config.abierto) return { error: "El fantasy aún no está abierto." };
  const alias = limpiar(d.alias, 30), nombre = limpiar(d.nombre, 60), contacto = limpiar(d.contacto, 80), pin = String(d.pin ?? "").trim();
  if (!aliasValido(alias)) return { error: "El nombre del equipo debe tener entre 3 y 30 letras." };
  if (nombre.length < 3) return { error: "Pon tu nombre y apellido (solo lo ve el club)." };
  if (contacto.length < 6) return { error: "Pon un teléfono o un email (por si ganas el premio)." };
  if (!/^\d{4,6}$/.test(pin)) return { error: "El PIN debe tener de 4 a 6 números." };
  if (!(await aliasLibre(alias))) return { error: "Ese nombre de equipo ya existe. Elige otro." };
  const t = nuevaSesion();
  const { error } = await db().from("fantasy_participantes").insert({ alias, nombre, mostrar: nombreCorto(nombre), contacto, pin_hash: hashPin(pin), sesion_hash: hashSesion(t), ...(await avatarGuardable(d)) });
  if (error) return { error: error.message };
  await guardarCookie(t);
  await refrescarJuego(); revalidatePath("/fantasy");
  return { ok: true };
}

/** Volver a entrar en otro móvil: nombre del equipo (o teléfono/email) + PIN */
export async function entrar(quien: string, pin: string): Promise<R> {
  const q = limpiar(quien, 80);
  if (!q || !/^\d{4,6}$/.test(String(pin ?? "").trim())) return { error: "Escribe tu equipo (o teléfono/email) y tu PIN." };
  const d = db();
  const esc = q.replace(/[%_,()"\\]/g, " ").trim();
  const { data } = await d.from("fantasy_participantes").select("id, pin_hash").or(`alias.ilike."${esc}",contacto.ilike."${esc}"`).not("pin_hash", "is", null).limit(3);
  const p = (data ?? []).find((x) => pinOk(String(pin).trim(), x.pin_hash as string));
  if (!p) { await new Promise((r) => setTimeout(r, 800)); return { error: "No coincide. Revisa el nombre y el PIN." }; }
  const t = nuevaSesion();
  await d.from("fantasy_participantes").update({ sesion_hash: hashSesion(t) }).eq("id", p.id);
  await guardarCookie(t);
  revalidateTag(TAG_DATOS); revalidatePath("/fantasy");
  return { ok: true };
}

/** Darse de baja: borra su equipo, sus alineaciones y sus mensajes */
export async function darmeDeBaja(): Promise<R> {
  const q = await quienSoy();
  if (!q.participante) return { error: "No estás apuntado." };
  await db().from("fantasy_participantes").delete().eq("id", q.participante.id);
  (await cookies()).delete(COOKIE_FANTASY);
  await refrescarJuego(); revalidatePath("/fantasy");
  return { ok: true };
}

/** Guarda la suscripción de avisos de este móvil (participantes sin cuenta de la app) */
export async function guardarAvisoFantasy(sub: { endpoint: string; p256dh: string; auth: string }): Promise<{ error?: string }> {
  const q = await quienSoy();
  if (!q.participante) return { error: "No estás apuntado." };
  if (!/^https:\/\//.test(sub.endpoint) || !sub.p256dh || !sub.auth) return { error: "Suscripción no válida." };
  const { error } = await db().from("fantasy_push").upsert({ endpoint: sub.endpoint, p256dh: sub.p256dh, auth: sub.auth, participante_id: q.participante.id });
  return error ? { error: error.message } : {};
}

/** Entrar con la cuenta de Coach Manager desde el propio Fantasy (en iPhone, el icono del Fantasy tiene su propia sesión) */
export async function entrarConCuenta(email: string, password: string): Promise<R> {
  const { createClient } = await import("@/lib/supabase/server");
  const supa = await createClient();
  const { error } = await supa.auth.signInWithPassword({ email: String(email ?? "").trim().toLowerCase(), password: String(password ?? "") });
  if (error) return { error: error.code === "invalid_credentials" ? "Email o contraseña incorrectos." : `No se ha podido entrar (${error.message}).` };
  revalidateTag(TAG_DATOS); revalidatePath("/fantasy");
  return { ok: true };
}

export async function salir() {
  (await cookies()).delete(COOKIE_FANTASY);
  revalidateTag(TAG_DATOS); revalidatePath("/fantasy");
}

/** Cambiar el nombre del equipo, el nombre visible y el avatar */
export async function guardarPerfil(d: { alias: string; mostrar: string } & Avatar): Promise<R> {
  const q = await quienSoy();
  if (!q.participante) return { error: "No estás apuntado." };
  const a = limpiar(d.alias, 30), m = limpiar(d.mostrar, 30);
  if (!aliasValido(a)) return { error: "El nombre del equipo debe tener entre 3 y 30 letras." };
  if (m.length < 2) return { error: "Pon cómo quieres que te vean (p. ej. Juan G.)." };
  if (!(await aliasLibre(a, q.participante.id))) return { error: "Ese nombre de equipo ya existe." };
  await db().from("fantasy_participantes").update({ alias: a, mostrar: m, ...(await avatarGuardable(d)) }).eq("id", q.participante.id);
  await refrescarJuego(); revalidatePath("/fantasy");
  return { ok: true };
}

/** Guarda el equipo de la jornada abierta, comprobando todas las reglas */
export async function guardarEquipo(d: { titulares: string[]; suplente: string | null; capitan: string; comodin: Comodin | null; duo: string | null }): Promise<R> {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { error: "No estás apuntado." };
  if (q.config.cerrada) return { error: "La temporada ya ha terminado." };
  const { liga } = await cargarLiga(q.config);
  const l = liga.abierta;
  if (!l || new Date().toISOString() >= liga.cierre(l)) return { error: "Los fichajes están cerrados. Se abren el lunes a las 9:30." };
  const precios = liga.precio(l);
  const ids = [...new Set(d.titulares)];
  if (ids.length !== 5) return { error: "Elige 5 titulares." };
  const todos = [...ids, ...(d.suplente ? [d.suplente] : [])];
  const js = todos.map((id) => liga.jugadores.get(id));
  if (js.some((j) => !j)) return { error: "Algún jugador ya no está disponible. Recarga la página." };
  const personas = js.map((j) => j!.persona);
  if (new Set(personas).size !== personas.length) return { error: "No puedes fichar dos veces a la misma persona (aunque juegue en dos equipos)." };
  const porEq = new Map<string, number>();
  for (const id of ids) { const e = liga.jugadores.get(id)!.equipoId; porEq.set(e, (porEq.get(e) ?? 0) + 1); }
  // Jornada especial de un solo equipo: solo sus jugadores y sin límite por equipo (los bloqueos de jugadores siguen)
  const solo = q.config.solo?.[l];
  if (solo && js.some((j) => j!.equipoId !== solo)) return { error: "Esta jornada solo se pueden fichar jugadoras del equipo que juega." };
  if (!solo && [...porEq.values()].some((n) => n > MAX_POR_EQUIPO)) return { error: `Máximo ${MAX_POR_EQUIPO} titulares del mismo equipo.` };
  if (!ids.includes(d.capitan)) return { error: "Elige un capitán entre tus titulares." };
  const bloq = liga.bloqueados(q.participante.id, l);
  const bloqueado = js.find((j) => bloq.has(j!.persona));
  if (bloqueado) return { error: `${bloqueado!.nombre} está bloqueado esta jornada (lo fichaste la anterior).` };
  // Dúo técnico (obligatorio)
  if (!d.duo) return { error: "Elige tu dúo técnico." };
  const duo = liga.duos.get(d.duo);
  if (!duo) return { error: "Ese dúo técnico no está disponible. Recarga la página." };
  if (solo && duo.equipoId !== solo) return { error: "Esta jornada solo vale el dúo técnico del equipo que juega." };
  if (!solo && bloq.has(duo.id)) return { error: `El dúo técnico ${duo.nombre} está bloqueado esta jornada (lo fichaste la anterior).` };
  const precioDuo = liga.precioDuo(l).get(duo.id)?.precio ?? 5;
  // Comodín: uno por jornada y cada uno una vez por temporada
  const usados = q.participante.comodines ?? {};
  if (d.comodin && usados[d.comodin] && usados[d.comodin] !== l) return { error: "Ese comodín ya lo has gastado esta temporada." };
  const espiados = (await misEspias(q.participante.id, l)).size;
  const presupuesto = PRESUPUESTO + (d.comodin === "presupuesto" ? 10 : 0) - espiados * COSTE_ESPIA;
  const coste = todos.reduce((s, id) => s + (precios.get(id)?.precio ?? 6), 0) + precioDuo;
  if (coste > presupuesto) return { error: `Te pasas del presupuesto: ${coste} ⭐ de ${presupuesto} ⭐${espiados ? ` (has gastado ${espiados * COSTE_ESPIA} ⭐ espiando)` : ""}.` };
  const ficha = (id: string) => ({ id, precio: precios.get(id)?.precio ?? 6 });
  const { error } = await db().from("fantasy_alineaciones").upsert({
    participante_id: q.participante.id, jornada: l, titulares: ids.map(ficha), suplente: d.suplente ? ficha(d.suplente) : null,
    capitan: d.capitan, comodin: d.comodin, coste, duo: { id: duo.id, precio: precioDuo }, updated_at: new Date().toISOString(),
  });
  if (error) return { error: error.message };
  // Apuntar el comodín gastado (o liberarlo si se ha quitado en esta misma jornada)
  const nuevos = { ...usados };
  for (const k of Object.keys(nuevos) as Comodin[]) if (nuevos[k] === l && k !== d.comodin) delete nuevos[k];
  if (d.comodin) nuevos[d.comodin] = l;
  await db().from("fantasy_participantes").update({ comodines: nuevos }).eq("id", q.participante.id);
  await refrescarJuego(); revalidatePath("/fantasy");
  return { ok: true };
}

/** Ver la alineación de otro equipo antes del cierre: cuesta COSTE_ESPIA ⭐ del presupuesto de esta jornada */
export async function espiar(objetivoId: string): Promise<R> {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { error: "No estás apuntado." };
  const { liga } = await cargarLiga(q.config);
  const l = liga.abierta;
  if (!l || new Date().toISOString() >= liga.cierre(l)) return { error: "Los fichajes ya están cerrados: las alineaciones ya se ven gratis." };
  if (objetivoId === q.participante.id) return { error: "Tu equipo ya lo ves." };
  if (!liga.alineacion(objetivoId, l)) return { error: "Ese equipo aún no ha fichado." };
  const ya = await misEspias(q.participante.id, l);
  if (ya.has(objetivoId)) return { ok: true };
  const mia = liga.alineacion(q.participante.id, l);
  const presupuesto = PRESUPUESTO + (mia?.comodin === "presupuesto" ? 10 : 0);
  const gastado = (mia?.coste ?? 0) + (ya.size + 1) * COSTE_ESPIA;
  if (gastado > presupuesto) return { error: `No te llegan las ⭐: espiar cuesta ${COSTE_ESPIA} ⭐ y solo te quedan ${Math.max(0, presupuesto - (mia?.coste ?? 0) - ya.size * COSTE_ESPIA)} ⭐ libres. Abarata tu equipo primero.` };
  const { error } = await db().from("fantasy_espias").insert({ participante_id: q.participante.id, objetivo_id: objetivoId, jornada: l });
  if (error && !/duplicate/i.test(error.message)) return { error: error.message };
  revalidatePath("/fantasy");
  return { ok: true };
}

// ---------- Chat ----------
export type Adjunto = { path: string; tipo: string; nombre: string };
export async function enviarMensaje(jornada: string, texto: string, adjunto?: Adjunto | null, respuestaA?: string | null): Promise<R> {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { error: "No estás apuntado." };
  const sil = silencio(q.participante);
  if (sil) return { error: sil };
  const t = limpiar(texto, 500);
  // Fotos: todos. Vídeos, audios y archivos: solo el administrador
  const adj = adjunto && (q.esAdmin || String(adjunto.tipo).startsWith("image/")) && /^chat\/[\w.-]+$/.test(adjunto.path)
    ? { path: adjunto.path, tipo: String(adjunto.tipo).slice(0, 60), nombre: limpiar(adjunto.nombre, 120), url: db().storage.from("fantasy-chat").getPublicUrl(adjunto.path).data.publicUrl }
    : null;
  if (!t && !adj) return { error: "Escribe algo." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jornada)) return { error: "Jornada no válida." };
  // «@all» avisa a todos: como mucho una vez cada 12 horas por persona (el admin, sin límite)
  const aTodos = /(^|\s)@all\b/i.test(t);
  if (aTodos && !q.esAdmin) {
    const hace12 = new Date(Date.now() - 12 * 3600e3).toISOString();
    const { data: previos } = await db().from("fantasy_mensajes").select("id").eq("participante_id", q.participante.id).eq("borrado", false).ilike("texto", "%@all%").gte("created_at", hace12).limit(1);
    if (previos?.length) return { error: "Solo puedes usar @all una vez cada 12 horas." };
  }
  // Respuesta a otro mensaje (como en WhatsApp): tiene que ser de la misma jornada
  let citado: { id: string; participante_id: string } | null = null;
  if (respuestaA && /^[0-9a-f-]{36}$/.test(respuestaA)) {
    const { data: m } = await db().from("fantasy_mensajes").select("id, participante_id, jornada").eq("id", respuestaA).maybeSingle();
    if (m && m.jornada === jornada) citado = { id: m.id as string, participante_id: m.participante_id as string };
  }
  const { error } = await db().from("fantasy_mensajes").insert({ jornada, participante_id: q.participante.id, texto: t, adjunto: adj, respuesta_a: citado?.id ?? null });
  if (error) return { error: error.message };
  // Avisar a quien le han respondido (si no es él mismo ni va a recibir ya el aviso de mención)
  if (citado && citado.participante_id !== q.participante.id) {
    const { data: aut } = await db().from("fantasy_participantes").select("id, perfil_id, alias").eq("id", citado.participante_id).maybeSingle();
    if (aut && !/(^|\s)@all\b/i.test(t) && !t.toLowerCase().includes(`@${(aut.alias as string).toLowerCase()}`)) {
      const { notificarFantasy } = await import("@/lib/notificar");
      await notificarFantasy(db(), [aut as { id: string; perfil_id: string | null }], `↩️ ${q.participante.alias} te ha respondido`, t ? (t.length > 200 ? `${t.slice(0, 197)}…` : t) : "📷 Foto", `/fantasy?v=jornada&j=${jornada}`);
    }
  }
  // Menciones: «@Nombre del equipo» avisa a esa persona; «@all», a todos
  if (t.includes("@")) {
    const bajo = t.toLowerCase();
    const { data: todos } = await db().from("fantasy_participantes").select("id, perfil_id, alias").neq("id", q.participante.id);
    const mencionados = aTodos ? (todos ?? []) : (todos ?? []).filter((p) => bajo.includes(`@${(p.alias as string).toLowerCase()}`));
    if (mencionados.length) {
      const { notificarFantasy } = await import("@/lib/notificar");
      await notificarFantasy(db(), mencionados as { id: string; perfil_id: string | null }[], aTodos ? `📣 ${q.participante.alias} en el chat` : `💬 ${q.participante.alias} te ha mencionado`, t.length > 200 ? `${t.slice(0, 197)}…` : t, `/fantasy?v=jornada&j=${jornada}`);
    }
  }
  revalidateTag(TAG_DATOS); revalidatePath("/fantasy");
  return { ok: true };
}

export async function leerMensajes(jornada: string, firmaAnterior?: string | null) {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { mensajes: [], avisos: [], silencio: null as string | null, firma: "", sinCambios: false };
  const yo = q.participante.id;
  // Apuntar que ha mirado el chat (para el resumen diario), como mucho cada 2 minutos
  const hace2 = new Date(Date.now() - 120e3).toISOString();
  await db().from("fantasy_participantes").update({ chat_visto: new Date().toISOString() }).eq("id", yo).or(`chat_visto.is.null,chat_visto.lt.${hace2}`);
  // «Firma» del chat: cuántos mensajes hay y cuándo cambió el último. Si es la misma, no se vuelve a descargar todo
  const { data: ult, count } = await db().from("fantasy_mensajes").select("actualizado", { count: "exact" }).eq("jornada", jornada).order("actualizado", { ascending: false }).limit(1);
  const firma = `${count ?? 0}|${(ult?.[0]?.actualizado as string | undefined) ?? ""}`;
  const [{ data: avisosP }, { data: fresco }] = await Promise.all([
    db().from("fantasy_moderacion").select("id, tipo, motivo, hasta, created_at").eq("participante_id", yo).eq("visto", false).order("created_at"),
    db().from("fantasy_participantes").select("silenciado, silenciado_hasta").eq("id", yo).maybeSingle(),
  ]);
  const avisosLista = (avisosP ?? []) as { id: string; tipo: string; motivo: string | null; hasta: string | null; created_at: string }[];
  const sil = silencio(fresco as { silenciado: boolean; silenciado_hasta: string | null } | null);
  if (firmaAnterior && firmaAnterior === firma) return { mensajes: [] as never[], avisos: avisosLista, silencio: sil, firma, sinCambios: true };
  const { data } = await db().from("fantasy_mensajes").select("id, texto, created_at, participante_id, borrado, adjunto, respuesta_a, fantasy_participantes!fantasy_mensajes_participante_id_fkey(alias, mostrar, emoji, color, foto)")
    .eq("jornada", jornada).order("created_at").limit(300);
  type P = { alias: string; mostrar: string | null; emoji: string | null; color: string | null; foto: string | null };
  const filas = (data ?? []) as unknown as { id: string; texto: string; created_at: string; participante_id: string; borrado: boolean; adjunto: (Adjunto & { url: string }) | null; respuesta_a: string | null; fantasy_participantes: P | null }[];
  const porId = new Map(filas.map((m) => [m.id, m]));
  const { data: reacc } = filas.length ? await db().from("fantasy_reacciones").select("mensaje_id, participante_id, emoji").in("mensaje_id", filas.map((m) => m.id)) : { data: [] };
  const rs = (reacc ?? []) as { mensaje_id: string; participante_id: string; emoji: string }[];
  const mensajes = filas.map((m) => {
    const mias = rs.filter((r) => r.mensaje_id === m.id);
    const cuenta: Record<string, number> = {};
    for (const r of mias) cuenta[r.emoji] = (cuenta[r.emoji] ?? 0) + 1;
    return {
      id: m.id, texto: m.borrado ? "" : m.texto, borrado: m.borrado, fecha: m.created_at, yo: m.participante_id === yo, autor: m.participante_id,
      alias: m.fantasy_participantes?.alias ?? "?", mostrar: m.fantasy_participantes?.mostrar ?? "", emoji: m.fantasy_participantes?.emoji ?? null, color: m.fantasy_participantes?.color ?? null, foto: m.fantasy_participantes?.foto ?? null,
      adjunto: m.borrado ? null : m.adjunto, reacciones: cuenta,
      cita: m.respuesta_a ? (() => { const c = porId.get(m.respuesta_a!); return c ? { id: c.id, alias: c.fantasy_participantes?.alias ?? "?", texto: c.borrado ? "Mensaje borrado" : c.texto || (c.adjunto ? (c.adjunto.tipo.startsWith("image/") ? "📷 Foto" : c.adjunto.tipo.startsWith("video/") ? "🎬 Vídeo" : "📎 Archivo") : ""), foto: !c.borrado && c.adjunto?.tipo.startsWith("image/") ? c.adjunto.url : null } : { id: m.respuesta_a!, alias: "", texto: "Mensaje de otra jornada", foto: null }; })() : null, miReaccion: mias.find((r) => r.participante_id === yo)?.emoji ?? null,
    };
  });
  return { mensajes, avisos: avisosLista, silencio: sil, firma, sinCambios: false };
}

/** Reaccionar a un mensaje (una reacción por persona; el mismo emoji otra vez la quita) */
export async function reaccionar(mensajeId: string, emoji: string | null): Promise<R> {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { error: "No estás apuntado." };
  if (!/^[0-9a-f-]{36}$/.test(mensajeId)) return { error: "No válido." };
  const d = db();
  const tocar = () => d.from("fantasy_mensajes").update({ actualizado: new Date().toISOString() }).eq("id", mensajeId);
  if (!emoji) { await d.from("fantasy_reacciones").delete().eq("mensaje_id", mensajeId).eq("participante_id", q.participante.id); await tocar(); return { ok: true }; }
  if (!(REACCIONES as readonly string[]).includes(emoji)) return { error: "Reacción no válida." };
  const { error } = await d.from("fantasy_reacciones").upsert({ mensaje_id: mensajeId, participante_id: q.participante.id, emoji, created_at: new Date().toISOString() }, { onConflict: "mensaje_id,participante_id" });
  if (!error) await tocar();
  return error ? { error: error.message } : { ok: true };
}

/** El participante ha leído el aviso del administrador */
export async function avisoVisto(id: string): Promise<R> {
  const q = await quienSoy();
  if (!q.participante) return { error: "Sin permiso." };
  await db().from("fantasy_moderacion").update({ visto: true }).eq("id", id).eq("participante_id", q.participante.id);
  return { ok: true };
}

/** Subir una imagen, vídeo o archivo al chat (solo el administrador): devuelve dónde subirlo directamente */
export async function urlSubidaChat(nombre: string, tipo: string, tam: number): Promise<{ path?: string; token?: string; error?: string }> {
  const q = await quienSoy();
  if (!q.acceso || !q.participante) return { error: "No estás apuntado." };
  const sil = silencio(q.participante);
  if (sil) return { error: sil };
  if (!q.esAdmin) {
    // Los demás: solo fotos, de hasta 8 MB y como mucho 15 al día
    if (!tipo.startsWith("image/")) return { error: "Solo se pueden enviar fotos." };
    if (tam > 8 * 1024 * 1024) return { error: "La foto es demasiado grande (máx. 8 MB)." };
    const { count } = await db().from("fantasy_mensajes").select("id", { count: "exact", head: true }).eq("participante_id", q.participante.id).not("adjunto", "is", null).gte("created_at", new Date(Date.now() - 864e5).toISOString());
    if ((count ?? 0) >= 15) return { error: "Ya has enviado 15 fotos hoy. Mañana más 😉" };
  }
  if (tam > 50 * 1024 * 1024) return { error: "Máximo 50 MB por archivo." };
  if (!/^(image|video|audio)\/|^application\/pdf$/.test(tipo)) return { error: "Solo imágenes, vídeos, audios o PDF." };
  const ext = (nombre.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? "bin").toLowerCase();
  const path = `chat/${Date.now()}-${randomBytes(4).toString("hex")}.${ext}`;
  const { data, error } = await db().storage.from("fantasy-chat").createSignedUploadUrl(path);
  if (error || !data) return { error: error?.message ?? "No se ha podido preparar la subida." };
  return { path, token: data.token };
}

export async function borrarMensaje(id: string): Promise<R> {
  const q = await quienSoy();
  if (!q.participante && !q.esAdmin) return { error: "Sin permiso." };
  const d = db();
  const { data: m } = await d.from("fantasy_mensajes").select("participante_id").eq("id", id).maybeSingle();
  if (!m) return { error: "No existe." };
  if (!q.esAdmin && m.participante_id !== q.participante?.id) return { error: "Solo puedes borrar tus mensajes." };
  await d.from("fantasy_mensajes").update({ borrado: true, actualizado: new Date().toISOString() }).eq("id", id);
  revalidateTag(TAG_DATOS); revalidatePath("/fantasy");
  return { ok: true };
}

// ---------- Administración (solo Gámez) ----------
async function admin() {
  const q = await quienSoy();
  if (!q.esAdmin) throw new Error("Solo el administrador.");
  return q;
}
export async function adminConfig(c: { abierto?: boolean; premio?: string; inicio?: string }): Promise<R> {
  await admin();
  const fila: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (c.abierto !== undefined) fila.abierto = c.abierto;
  if (c.premio !== undefined) fila.premio = limpiar(c.premio, 200) || null;
  if (c.inicio && /^\d{4}-\d{2}-\d{2}$/.test(c.inicio)) fila.inicio = c.inicio;
  const { error } = await db().from("fantasy_config").update(fila).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return error ? { error: error.message } : { ok: true };
}
export async function adminEspecial(lunes: string, partidoId: string, poner: boolean): Promise<R> {
  const q = await admin();
  const esp = { ...q.config.especiales };
  // Un solo «partido de la jornada» por semana: elegir otro sustituye al anterior; tocar el elegido lo quita
  esp[lunes] = poner ? [partidoId] : (esp[lunes] ?? []).filter((x) => x !== partidoId);
  if (!esp[lunes].length) delete esp[lunes];
  await db().from("fantasy_config").update({ especiales: esp }).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
export async function adminAnular(lunes: string, anular: boolean): Promise<R> {
  const q = await admin();
  const s = new Set(q.config.anuladas);
  if (anular) s.add(lunes); else s.delete(lunes);
  await db().from("fantasy_config").update({ anuladas: [...s] }).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
/** Moderación del chat: avisar a alguien por un comentario o silenciarle un tiempo (horas; 0 = quitar; -1 = indefinido) */
export async function adminModerar(d: { participanteId: string; tipo: "aviso" | "silencio"; horas?: number; motivo: string; mensajeId?: string | null; borrar?: boolean }): Promise<R> {
  await admin();
  const dd = db();
  const motivo = limpiar(d.motivo, 300) || null;
  const { data: p } = await dd.from("fantasy_participantes").select("id, perfil_id, alias").eq("id", d.participanteId).maybeSingle();
  if (!p) return { error: "No existe." };
  if (d.mensajeId && d.borrar) await dd.from("fantasy_mensajes").update({ borrado: true, actualizado: new Date().toISOString() }).eq("id", d.mensajeId);
  const { notificarFantasy } = await import("@/lib/notificar");
  if (d.tipo === "aviso") {
    await dd.from("fantasy_moderacion").insert({ participante_id: p.id, tipo: "aviso", motivo, mensaje_id: d.mensajeId ?? null });
    await notificarFantasy(dd, [p as { id: string; perfil_id: string | null }], "⚠️ Aviso del administrador", motivo ?? "Cuida lo que escribes en el chat del Fantasy.", "/fantasy?v=jornada");
  } else {
    const h = d.horas ?? 24;
    if (h === 0) {
      await dd.from("fantasy_participantes").update({ silenciado: false, silenciado_hasta: null }).eq("id", p.id);
    } else {
      const hasta = h < 0 ? null : new Date(Date.now() + h * 3600e3).toISOString();
      await dd.from("fantasy_participantes").update(h < 0 ? { silenciado: true } : { silenciado_hasta: hasta }).eq("id", p.id);
      await dd.from("fantasy_moderacion").insert({ participante_id: p.id, tipo: "silencio", motivo, hasta, mensaje_id: d.mensajeId ?? null });
      const cuando = hasta ? new Date(hasta).toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" }) : null;
      await notificarFantasy(dd, [p as { id: string; perfil_id: string | null }], "🔇 Te han silenciado en el chat", `${cuando ? `Hasta el ${cuando}.` : "Hasta nuevo aviso."}${motivo ? ` Motivo: ${motivo}` : ""}`, "/fantasy?v=jornada");
    }
  }
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}

export async function adminSilenciar(id: string, silenciar: boolean): Promise<R> {
  await admin();
  await db().from("fantasy_participantes").update(silenciar ? { silenciado: true } : { silenciado: false, silenciado_hasta: null }).eq("id", id);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
export async function adminQuitarFoto(id: string): Promise<R> {
  await admin();
  await db().from("fantasy_participantes").update({ foto: null }).eq("id", id);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
export async function adminBorrarParticipante(id: string): Promise<R> {
  await admin();
  await db().from("fantasy_participantes").delete().eq("id", id);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
/** Cerrar la temporada: el primero de la general es el campeón (y sale en Noticias) */
export async function adminCerrarTemporada(cerrar: boolean): Promise<R> {
  const q = await admin();
  if (!cerrar) { await db().from("fantasy_config").update({ cerrada: false, campeon: null }).eq("id", 1); await refrescarJuego(); revalidatePath("/fantasy", "layout"); return { ok: true }; }
  const { liga } = await cargarLiga(q.config);
  const campeon = liga.general[0];
  if (!campeon) return { error: "No hay participantes." };
  const d = db();
  await d.from("fantasy_config").update({ cerrada: true, campeon: campeon.id }).eq("id", 1);
  await d.from("noticias").insert({
    titulo: `🏆 ¡${campeon.alias} gana el Fantasy Turó!`,
    contenido: `${campeon.alias} es el campeón del Fantasy Turó con ${campeon.total} puntos.${q.config.premio ? `\n\nPremio: ${q.config.premio}` : ""}\n\n¡Enhorabuena y gracias a todos por participar!`,
    resumen: `${campeon.alias} gana el Fantasy Turó con ${campeon.total} puntos.`,
    autor_id: q.perfil!.id, publicada_en: new Date().toISOString(),
  });
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  revalidatePath("/noticias");
  return { ok: true };
}

// ---------- Jornada de prueba (solo administrador) ----------
/** Crea 4 equipos automáticos (y uno para ti si no tienes) con la jornada anterior, para ver todo funcionando con datos reales */
export async function adminCrearPrueba(): Promise<R> {
  const q = await admin();
  if (q.config.prueba) return { error: "Ya hay una prueba en marcha. Bórrala primero." };
  const { sumarDias, lunesDe } = await import("@/lib/pistas");
  const { hoyLocal } = await import("@/lib/fechas");
  const jornada = sumarDias(lunesDe(hoyLocal()), -7);
  const d = db();
  const cfgPrueba = { ...q.config, inicio: jornada };
  const { liga, partidos } = await cargarLiga(cfgPrueba);
  const sem = liga.semana(jornada), precios = liga.precio(jornada);
  const jugaron = [...sem.entries()].filter(([, x]) => x.jugo).map(([id]) => id);
  if (jugaron.length < 10) return { error: "La semana pasada no hay suficientes estadísticas cargadas para la prueba." };
  // Semilla fija por bot para que cada equipo sea distinto
  const azar = (semilla: number) => () => { semilla = (semilla * 9301 + 49297) % 233280; return semilla / 233280; };
  const montar = (semilla: number) => {
    const r = azar(semilla);
    const orden = [...jugaron].sort(() => r() - 0.5);
    const tit: string[] = [], porEq = new Map<string, number>(), pers = new Set<string>();
    let gasto = 0;
    for (const id of orden) {
      const j = liga.jugadores.get(id)!, p = precios.get(id)?.precio ?? 6;
      const quedan = 5 - tit.length;
      if (pers.has(j.persona) || (porEq.get(j.equipoId) ?? 0) >= MAX_POR_EQUIPO || gasto + p + (quedan - 1) * 4 + 4 > PRESUPUESTO) continue;
      tit.push(id); pers.add(j.persona); porEq.set(j.equipoId, (porEq.get(j.equipoId) ?? 0) + 1); gasto += p;
      if (tit.length === 5) break;
    }
    const sup = [...liga.jugadores.keys()].find((id) => !pers.has(liga.jugadores.get(id)!.persona) && gasto + (precios.get(id)?.precio ?? 6) <= PRESUPUESTO);
    if (sup) gasto += precios.get(sup)?.precio ?? 6;
    return { tit, sup: sup ?? null, capitan: tit[Math.floor(r() * tit.length)], coste: gasto };
  };
  const bots = [
    { alias: "🧪 Los Triples", emoji: "🔥", color: "#d81f2f", comodin: "capitan3" },
    { alias: "🧪 Peira Ballers", emoji: "🦅", color: "#1d4ed8", comodin: null },
    { alias: "🧪 Turó Dream Team", emoji: "👑", color: "#e08a00", comodin: "banquillo" },
    { alias: "🧪 Rebote Ofensivo", emoji: "🐺", color: "#0f9d58", comodin: null },
  ];
  const { data: creados, error } = await d.from("fantasy_participantes")
    .insert(bots.map((b) => ({ alias: b.alias, nombre: "Equipo de prueba", mostrar: "Prueba", emoji: b.emoji, color: b.color, prueba: true }))).select("id, alias");
  if (error || !creados) return { error: error?.message ?? "No se han podido crear los equipos de prueba." };
  const ficha = (id: string) => ({ id, precio: precios.get(id)?.precio ?? 6 });
  const filas = creados.map((c, i) => {
    const m = montar(11 + i * 17);
    return { participante_id: c.id, jornada, titulares: m.tit.map(ficha), suplente: m.sup ? ficha(m.sup) : null, capitan: m.capitan, comodin: bots[i].comodin, coste: m.coste };
  });
  let alineacionAdmin = false;
  if (q.participante && !liga.alineacion(q.participante.id, jornada)) {
    const m = montar(99);
    filas.push({ participante_id: q.participante.id, jornada, titulares: m.tit.map(ficha), suplente: m.sup ? ficha(m.sup) : null, capitan: m.capitan, comodin: null, coste: m.coste });
    alineacionAdmin = true;
  }
  await d.from("fantasy_alineaciones").insert(filas);
  // Un partido de esa semana como especial y unos mensajes en el chat
  const ini = new Date(`${jornada}T00:00:00Z`).toISOString(), fin = new Date(`${sumarDias(jornada, 7)}T00:00:00Z`).toISOString();
  const especial = partidos.find((p) => liga.pool.has(p.equipo_id) && p.fecha >= ini && p.fecha < fin)?.id ?? null;
  const esp = { ...q.config.especiales };
  if (especial) esp[jornada] = [...new Set([...(esp[jornada] ?? []), especial])];
  await d.from("fantasy_mensajes").insert([
    { jornada, participante_id: creados[0].id, texto: "¡Vaya jornada! Mi capitán ha estado on fire 🔥" },
    { jornada, participante_id: creados[1].id, texto: "La ganga de la semana me ha salvado 😅" },
    { jornada, participante_id: creados[2].id, texto: "¿Alguien sabe si el U18 juega el sábado o el domingo?" },
  ]);
  await d.from("fantasy_config").update({ inicio: jornada, especiales: esp, prueba: { inicio: q.config.inicio, jornada, especial, alineacionAdmin } }).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}

/** Borra todo lo de la prueba y lo deja como estaba */
export async function adminBorrarPrueba(): Promise<R> {
  const q = await admin();
  const p = q.config.prueba;
  if (!p) return { ok: true };
  const d = db();
  await d.from("fantasy_participantes").delete().eq("prueba", true);
  if (p.alineacionAdmin && q.participante) await d.from("fantasy_alineaciones").delete().eq("participante_id", q.participante.id).eq("jornada", p.jornada);
  if (q.participante) await d.from("fantasy_mensajes").delete().eq("participante_id", q.participante.id).eq("jornada", p.jornada);
  const esp = { ...q.config.especiales };
  if (p.especial && esp[p.jornada]) { esp[p.jornada] = esp[p.jornada].filter((x) => x !== p.especial); if (!esp[p.jornada].length) delete esp[p.jornada]; }
  await d.from("fantasy_config").update({ inicio: p.inicio, especiales: esp, prueba: null }).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}

/** Nombre del dúo técnico de un equipo (lo que se ve en el Fantasy) */
export async function adminDuo(equipoId: string, nombre: string): Promise<R> {
  const q = await admin();
  const n = limpiar(nombre, 80);
  const duos = { ...q.config.duos };
  if (n) duos[equipoId] = n; else delete duos[equipoId];
  await db().from("fantasy_config").update({ duos }).eq("id", 1);
  await refrescarJuego(); revalidatePath("/fantasy", "layout");
  return { ok: true };
}
