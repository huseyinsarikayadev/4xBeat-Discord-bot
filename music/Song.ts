export interface Song {
    title: string;
    url: string;
    duration: number;
    thumbnail: string;
    requestedBy?: string;
    source?: "youtube" | "soundcloud";
    fallbackQuery?: string;
}