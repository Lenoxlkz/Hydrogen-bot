declare module 'yt-search' {
  interface YtsVideoResult {
    videoId: string;
    url: string;
    title: string;
    description?: string;
    image?: string;
    thumbnail?: string;
    seconds?: number;
    timestamp?: string;
    duration?: {
      seconds?: number;
      timestamp?: string;
    };
    views?: number;
    liveNow?: boolean;
    author?: {
      name?: string;
      url?: string;
    };
  }

  interface YtsSearchResult {
    videos: YtsVideoResult[];
  }

  function yts(query: string): Promise<YtsSearchResult>;
  function yts(options: { videoId: string }): Promise<YtsVideoResult>;
  export default yts;
}
