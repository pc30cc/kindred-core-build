import Foundation

/// The brand's own site, in the app's language (owner, 2026-11-01).
///
/// Every link names the language: `https://<site>/en`, `/en/privacy`,
/// `/en/terms` in English; `/fa/…`, `/tr/…` and `/ar/…` likewise. The site
/// remembers it and opens its plain address (`/`, `/privacy`) in that
/// language and its currency (owner, 2026-12-27: the address stays the same,
/// and search engines see the Persian site alone). Persian is named too, or
/// a phone that last opened the site in English would stay in English. The links at the foot of Settings and of the sign-in
/// screen open those pages, in the language the app is showing.
///
/// The site's address is still Super Admin's: the root is taken from the
/// website link set for the app (Mobile App → iOS → In-app settings), or
/// before sign-in from the platform's canonical site, so moving the site
/// moves the links. Without either the configured pages are used as they are.
///
/// A brand whose site is laid out its own way keeps the links it is given
/// (`AppBrand.localizedSitePaths`).
enum SiteLinks {
    /// Whether this brand's links follow the language.
    static var followsLanguage: Bool { AppBrand.localizedSitePaths }

    enum Page: String {
        case home = ""
        case privacy = "privacy"
        case terms = "terms"
    }

    /// The path segment that asks the site for a language.
    static func languageSegment(_ language: Language) -> String { language.rawValue }

    /// `https://host` of the website link, nothing else of it.
    static func root(of website: URL?) -> URL? {
        guard let website,
              let scheme = website.scheme?.lowercased(), scheme == "https",
              let host = website.host(), !host.isEmpty
        else { return nil }
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = host
        parts.port = website.port
        return parts.url
    }

    /// A page of the site in `language`, or nil when the site's address is unknown.
    static func page(_ page: Page, website: URL?, language: Language) -> URL? {
        guard let root = root(of: website) else { return nil }
        let segments = [languageSegment(language), page.rawValue].filter { !$0.isEmpty }
        var parts = URLComponents(url: root, resolvingAgainstBaseURL: false)
        parts?.path = "/" + segments.joined(separator: "/")
        return parts?.url
    }

    /// The website row's link.
    static func website(_ website: URL?, language: Language, followsLanguage: Bool = SiteLinks.followsLanguage) -> URL? {
        guard followsLanguage else { return website }
        return page(.home, website: website, language: language) ?? website
    }

    /// The privacy policy and the terms.
    static func legal(
        _ configured: LegalLinks,
        website: URL?,
        language: Language,
        followsLanguage: Bool = SiteLinks.followsLanguage
    ) -> LegalLinks {
        guard followsLanguage, root(of: website) != nil else { return configured }
        return LegalLinks(
            privacyPolicy: page(.privacy, website: website, language: language),
            terms: page(.terms, website: website, language: language)
        )
    }
}
