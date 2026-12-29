import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { APP_CONFIG } from "../config.js";

export const supabase = createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseAnonKey);

export const api = {
  verifyPin: (pin) => supabase.rpc("admin_verify_pin", { p_pin: pin }),
  setPin: (currentPin, newPin) => supabase.rpc("admin_set_pin", { p_current_pin: currentPin, p_new_pin: newPin }),
  upsertPlayer: (pin, player) => supabase.rpc("admin_upsert_player", { p_pin: pin, p_player: player }),
  deletePlayer: (pin, playerId) => supabase.rpc("admin_delete_player", { p_pin: pin, p_player_id: playerId }),
  upsertTournament: (pin, tournament) => supabase.rpc("admin_upsert_tournament", { p_pin: pin, p_tournament: tournament }),
  deleteTournament: (pin, tournamentId) => supabase.rpc("admin_delete_tournament", { p_pin: pin, p_tournament_id: tournamentId }),
  setTournamentPlayers: (pin, tournamentId, entries) =>
    supabase.rpc("admin_set_tournament_players", { p_pin: pin, p_tournament_id: tournamentId, p_entries: entries }),
  replaceMatches: (pin, tournamentId, matches) =>
    supabase.rpc("admin_replace_matches", { p_pin: pin, p_tournament_id: tournamentId, p_matches: matches })
};

export function subscribeRealtime(onChange) {
  return supabase
    .channel("darts-live-hub")
    .on("postgres_changes", { event: "*", schema: "public", table: "tournaments" }, onChange)
    .on("postgres_changes", { event: "*", schema: "public", table: "tournament_players" }, onChange)
    .on("postgres_changes", { event: "*", schema: "public", table: "matches" }, onChange)
    .on("postgres_changes", { event: "*", schema: "public", table: "players" }, onChange)
    .subscribe();
}