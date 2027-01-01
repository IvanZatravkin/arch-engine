export declare const openFixtureDirectory: (files: Readonly<Record<string, string>>) => {
    rootDirectory: string;
    close: () => void;
};
/** CLI tests use the real directory without borrowing a synchronous compiler session across await. */
export declare const withFixtureDirectory: <T>(files: Readonly<Record<string, string>>, inspect: (directory: {
    rootDirectory: string;
}) => Promise<T>) => Promise<T>;
