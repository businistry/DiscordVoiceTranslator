import "dotenv/config";
import { REST, Routes, SlashCommandBuilder } from "discord.js";

const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID } = process.env;

if (!DISCORD_TOKEN || !DISCORD_CLIENT_ID || !DISCORD_GUILD_ID) {
  throw new Error(
    "DISCORD_TOKEN, DISCORD_CLIENT_ID, and DISCORD_GUILD_ID are required to register commands."
  );
}

const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join your voice channel and translate live speech.")
    .addStringOption((option) =>
      option
        .setName("target_language")
        .setDescription("Language to translate speech into")
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("language")
    .setDescription("Change the translation target language.")
    .addStringOption((option) =>
      option
        .setName("target_language")
        .setDescription("Language to translate speech into")
        .setRequired(true)
    ),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Disconnect the translator from voice."),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show the translator status.")
].map((command) => command.toJSON());

const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);

await rest.put(Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID), {
  body: commands
});

console.log("Registered Discord slash commands.");
