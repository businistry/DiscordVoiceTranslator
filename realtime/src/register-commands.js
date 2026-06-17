import "dotenv/config";
import { REST, Routes, SlashCommandBuilder } from "discord.js";

const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID) {
  throw new Error("DISCORD_TOKEN and DISCORD_CLIENT_ID are required to register commands.");
}

const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join your voice channel and translate speech in real time.")
    .addStringOption((option) =>
      option
        .setName("target_language")
        .setDescription("Language to translate into (defaults to DEFAULT_TARGET_LANGUAGE).")
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("language")
    .setDescription("Change the translation target language while connected.")
    .addStringOption((option) =>
      option
        .setName("target_language")
        .setDescription("Language to translate into.")
        .setRequired(true)
    ),
  new SlashCommandBuilder().setName("leave").setDescription("Disconnect from the voice channel."),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show connection status and the current target language.")
].map((command) => command.toJSON());

const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);

const route = DISCORD_GUILD_ID
  ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
  : Routes.applicationCommands(DISCORD_CLIENT_ID);

await rest.put(route, { body: commands });
console.log(
  DISCORD_GUILD_ID
    ? `Registered guild commands for ${DISCORD_GUILD_ID}.`
    : "Registered global commands (may take up to an hour to propagate)."
);
