
import {
    AudioPlayer,
    VoiceConnection,
    createAudioPlayer,
    createAudioResource,
    joinVoiceChannel,
    StreamType,
    AudioPlayerStatus,
    VoiceConnectionStatus,
    entersState
} from "@discordjs/voice";

import { spawn, ChildProcess } from "child_process";
import path from "path";
import ffmpegStatic from "ffmpeg-static";
import { Song } from "./Song.js";
import { VoiceBasedChannel } from "discord.js";
import { EventEmitter } from "events";

const ffmpegPath = ffmpegStatic as unknown as string;

const ytdlpPath = path.join(
    process.cwd(),
    "node_modules",
    "youtube-dl-exec",
    "bin",
    "yt-dlp.exe"
);

export class Player extends EventEmitter {

    public audioPlayer: AudioPlayer;
    public voiceConnection: VoiceConnection | null = null;

    private ytdlpProcess: ChildProcess | null = null;
    private ffmpegProcess: ChildProcess | null = null;

    private playbackAttempt = 0;
    private suppressIdle = false;

    constructor() {
        super();

        this.audioPlayer = createAudioPlayer();

        this.audioPlayer.on("error", (error) => {
            console.error("AudioPlayer hata:", error);
        });

        this.audioPlayer.on(AudioPlayerStatus.Playing, () => {
            console.log("🎶 Şarkı çalmaya başladı");
            this.emit("playing");
        });

        this.audioPlayer.on(AudioPlayerStatus.Idle, () => {

            this.killCurrentProcesses();

            if (this.suppressIdle) {
                this.suppressIdle = false;
                return;
            }

            this.emit("idle");
        });
    }

    public async connect(channel: VoiceBasedChannel): Promise<void> {

        if (this.voiceConnection) {
            if (this.voiceConnection.joinConfig.channelId === channel.id) {
                return;
            }

            this.voiceConnection.destroy();
            this.voiceConnection = null;
        }

        this.voiceConnection = joinVoiceChannel({
            channelId: channel.id,
            guildId: channel.guild.id,
            adapterCreator: channel.guild.voiceAdapterCreator
        });

        this.voiceConnection.on(
            VoiceConnectionStatus.Disconnected,
            () => {
                console.log("🔌 VoiceConnection: Disconnected");

                this.killCurrentProcesses();
                this.emit("disconnected");

                this.voiceConnection = null;
            }
        );

        this.voiceConnection.on(
            VoiceConnectionStatus.Destroyed,
            () => {
                console.log("💥 VoiceConnection: Destroyed");
            }
        );

        try {
            await entersState(
                this.voiceConnection,
                VoiceConnectionStatus.Ready,
                20_000
            );
        } catch (error) {
            console.error("❌ VoiceConnection Ready timeout:", error);

            this.voiceConnection.destroy();
            this.voiceConnection = null;

            throw error;
        }

        this.voiceConnection.subscribe(this.audioPlayer);
    }

    private killCurrentProcesses(): void {

        if (this.ytdlpProcess) {
            this.ytdlpProcess.kill();
            this.ytdlpProcess = null;
        }

        if (this.ffmpegProcess) {
            this.ffmpegProcess.kill();
            this.ffmpegProcess = null;
        }
    }

    public async play(song: Song | string): Promise<void> {

        this.killCurrentProcesses();

        const attempt = ++this.playbackAttempt;

        const url = typeof song === "string"
            ? song
            : song.url;

        const ytdlp = spawn(
            ytdlpPath,
            [
                "-f",
                "bestaudio/best",
                "-o",
                "-",
                "--no-playlist",
                url
            ],
            {
                stdio: ["ignore", "pipe", "pipe"]
            }
        );

        const ffmpeg = spawn(
            ffmpegPath,
            [
                "-i", "pipe:0",
                "-f", "s16le",
                "-ar", "48000",
                "-ac", "2",
                "-loglevel", "error",
                "pipe:1"
            ],
            {
                stdio: ["pipe", "pipe", "pipe"]
            }
        );

        this.ytdlpProcess = ytdlp;
        this.ffmpegProcess = ffmpeg;

        ytdlp.stdout!.pipe(ffmpeg.stdin!);

        let settled = false;
        let errorOutput = "";

        return new Promise<void>((resolve, reject) => {

            const cleanup = () => {
                clearTimeout(timeout);

                this.audioPlayer.off(
                    AudioPlayerStatus.Playing,
                    onPlaying
                );
            };

            const fail = (error: Error) => {

                if (settled || attempt !== this.playbackAttempt) {
                    return;
                }

                settled = true;
                cleanup();

                console.error("❌ Şarkı başlatılamadı:", error.message);

                this.suppressIdle = true;

                if (this.audioPlayer.state.status !== AudioPlayerStatus.Idle) {
                    this.audioPlayer.stop(true);
                } else {
                    this.suppressIdle = false;
                }

                this.killCurrentProcesses();

                reject(error);
            };

            const onPlaying = () => {

                if (settled || attempt !== this.playbackAttempt) {
                    return;
                }

                settled = true;
                cleanup();

                console.log("✅ Oynatma başladı:", url);

                resolve();
            };

            const timeout = setTimeout(() => {
                fail(new Error("Oynatma zaman aşımına uğradı."));
            }, 15_000);

            this.audioPlayer.once(
                AudioPlayerStatus.Playing,
                onPlaying
            );

            ytdlp.stderr!.on("data", (data: Buffer) => {

                const msg = data.toString();
                errorOutput += msg;

                if (msg.includes("ERROR")) {
                    console.error("❌ yt-dlp hata:", msg);
                }
            });

            ffmpeg.stderr!.on("data", (data: Buffer) => {

                const msg = data.toString();

                if (msg.toLowerCase().includes("error")) {
                    console.error("❌ ffmpeg hata:", msg);
                }
            });

            ytdlp.stdout!.on("error", (error: Error) => {
                fail(error);
            });

            ffmpeg.stdin!.on("error", (error: NodeJS.ErrnoException) => {

                if (error.code !== "EPIPE") {
                    fail(error);
                }
            });

            ytdlp.on("error", (error) => {
                fail(error);
            });

            ffmpeg.on("error", (error) => {
                fail(error);
            });

            ytdlp.on("close", (code) => {

                if (!settled && code !== 0) {
                    fail(
                        new Error(
                            errorOutput || `yt-dlp çıkış kodu: ${code}`
                        )
                    );
                }
            });

            ffmpeg.on("close", (code) => {

                if (!settled && code !== 0) {
                    fail(new Error(`ffmpeg çıkış kodu: ${code}`));
                }
            });

            const resource = createAudioResource(
                ffmpeg.stdout!,
                {
                    inputType: StreamType.Raw
                }
            );

            this.audioPlayer.play(resource);
        });
    }

    public stop(): void {

        this.playbackAttempt++;

        this.killCurrentProcesses();

        this.audioPlayer.stop(true);

        if (this.voiceConnection) {
            this.voiceConnection.destroy();
            this.voiceConnection = null;
        }
    }

    public skip(): void {
        this.audioPlayer.stop();
    }
}
