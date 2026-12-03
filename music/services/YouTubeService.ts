
import { search } from "play-dl";
import { Song } from "../Song.js";
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";

const execFileAsync = promisify(execFile);

const ytdlpPath = path.join(
    process.cwd(),
    "node_modules",
    "youtube-dl-exec",
    "bin",
    "yt-dlp.exe"
);

export class YouTubeService {

    public async resolve(query: string): Promise<Song> {

        if (this.isSoundCloudUrl(query)) {
            return await this.resolveFromUrl(query, "soundcloud");
        }

        if (this.isYouTubeUrl(query)) {
            return await this.resolveFromUrl(query, "youtube");
        }

        try {
            return await this.resolveFromSearch(query);
        } catch (error) {
            console.log("YouTube araması başarısız:", error);
        }

        console.log("SoundCloud araması deneniyor:", query);

        return await this.resolveFromSoundCloudSearch(query);
    }

    private isYouTubeUrl(query: string): boolean {
        return (
            query.includes("youtube.com") ||
            query.includes("youtu.be")
        );
    }

    private isSoundCloudUrl(query: string): boolean {
        return query.includes("soundcloud.com");
    }

    private async search(query: string) {

        return await search(query, {
            limit: 1,
            source: {
                youtube: "video"
            }
        });

    }

    private async searchWithYtdlp(query: string) {

        const { stdout } = await execFileAsync(
            ytdlpPath,
            [
                `ytsearch1:${query}`,
                "--skip-download",
                "--print",
                "%(id)s",
                "--print",
                "%(title)s",
                "--print",
                "%(duration)s",
                "--print",
                "%(thumbnail)s",
            ]
        );

        const lines = stdout.trim().split("\n");

        return {
            id: lines[0],
            title: lines[1],
            duration: Number(lines[2] ?? 0),
            thumbnail: lines[3] ?? ""
        };

    }

    private async resolveFromUrl(
        query: string,
        source: "youtube" | "soundcloud"
    ): Promise<Song> {

        console.log("URL:", query);

        const { stdout } = await execFileAsync(
            ytdlpPath,
            [
                "--dump-single-json",
                "--skip-download",
                "--no-warnings",
                "--no-playlist",
                query
            ],
            {
                maxBuffer: 10 * 1024 * 1024
            }
        );

        const video = JSON.parse(stdout);

        console.log("TITLE:", video.title);

        return {
            title: video.title ?? "Bilinmeyen",
            url: query,
            duration: Number(video.duration ?? 0),
            thumbnail: video.thumbnail ?? "",
            source,
            fallbackQuery: source === "youtube" ? video.title : undefined
        };
    }

    private async resolveFromSearch(query: string): Promise<Song> {

        let results: Awaited<ReturnType<typeof this.search>>;

        try {
            results = await this.search(query);

            console.log("PLAY-DL RESULT:", results.length);

        } catch (error) {

            console.log("PLAY-DL ERROR:", error);

            results = [];
        }

        if (!results.length) {

            console.log("play-dl sonuç bulamadı, yt-dlp deneniyor.");

            const video = await this.searchWithYtdlp(query);

            console.log("YT-DLP ID:", video.id);

            if (!video.id) {
                throw new Error("Şarkı bulunamadı.");
            }

            return {
                title: video.title,
                url: `https://www.youtube.com/watch?v=${video.id}`,
                duration: video.duration,
                thumbnail: video.thumbnail,
                source: "youtube",
                fallbackQuery: query
            };
        }

        const video = results[0];

        if (!video.url) {
            throw new Error("Video URL bulunamadı.");
        }

        return {
            title: video.title ?? "Bilinmeyen",
            url: video.url,
            duration: video.durationInSec ?? 0,
            thumbnail: video.thumbnails?.[0]?.url ?? "",
            source: "youtube",
            fallbackQuery: query
        };

    }

    public async resolveFromSoundCloudSearch(query: string): Promise<Song> {

        const { stdout } = await execFileAsync(
            ytdlpPath,
            [
                `scsearch1:${query}`,
                "--skip-download",
                "--no-warnings",
                "--dump-single-json",
                "--flat-playlist"
            ],
            {
                maxBuffer: 10 * 1024 * 1024
            }
        );

        const result = JSON.parse(stdout);
        const track = result.entries?.[0];

        if (!track) {
            throw new Error("SoundCloud'da şarkı bulunamadı.");
        }

        const url = track.webpage_url ?? track.url;

        if (!url) {
            throw new Error("SoundCloud şarkı bağlantısı alınamadı.");
        }

        return {
            title: track.title ?? "Bilinmeyen",
            url,
            duration: Number(track.duration ?? 0),
            thumbnail: track.thumbnail ?? "",
            source: "soundcloud"
        };
    }

}
