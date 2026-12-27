# Economic data, filings, policy and news

In Plugins → Apps choose a source, connect it and check its overview. Each connection checks the same first page that the overview displays. Searches send the terms or identifiers to that provider over HTTPS. The operations read one bounded response per call. An empty or truncated page cannot establish that no matching record exists.

World Bank, IMF and GDELT receive an Orsus user agent on anonymous requests. For HTTP 401 or 403, check the provider’s public API policy. For connection failures, check your network and the service status before retrying.

## Economic observations

- [World Bank Indicators](https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures) needs no key. `indicators.list` shows the first page of indicator codes. For `indicators.read`, supply an uppercase three-letter country or aggregate code, an indicator and inclusive years. For example, use `{"country":"JPN","indicator":"NY.GDP.MKTP.CD","from":2019,"to":2024}`. At most 100 rows are requested. Narrow the years for longer series. Check the indicator name for units when the unit field is empty.
- [IMF DataMapper](https://www.imf.org/external/datamapper/api/v1/help) needs no key. Search English names and codes with `indicators.search`, then use `indicators.read` with a country, indicator and optional year. For example, `{"country":"USA","indicator":"NGDP_RPCH","year":2024}`. Annual series may include estimates or projections. Check the IMF release and units before comparison.
- [FRED](https://fred.stlouisfed.org/docs/api/fred/api_key.html) requires each user’s own key. The overview shows monthly FEDFUNDS in percent. Run `series.search` with a query, then `series.read` with the series ID and optional ISO dates `start` and `end`. Decimal strings retain source precision. Missing observations return null. The key is sent as an HTTPS query parameter. Keep request URLs out of logs. Review the [terms and third-party data rights](https://fred.stlouisfed.org/docs/api/terms_of_use.html) before redistribution.

**This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.**

## Filings and policy documents

- [SEC EDGAR](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) needs your actual organization name in ASCII, contact email and a default issuer CIK. Orsus sends the organization and email in the User-Agent. `filings.search` takes a numeric CIK string and optional exact form such as `10-K`. It reads the recent submissions block and links to each filing index. Older archives and full-text search are outside this operation. The app spaces request attempts by at least 110 ms. Keep all clients and machines together within the [SEC limit](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data) of ten requests per second.
- [Federal Register](https://www.federalregister.gov/developers/documentation/api/v1) needs no key. Use `documents.search` with a phrase and optional page starting at 1. Read the linked document and its official published edition to verify the text and effective dates.

## Global news

[GDELT DOC 2.0](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/) needs no key. The overview shows climate news for 24 hours. Use `articles.search` for links and `coverage.timeline` for coverage as a percentage of monitored news. Both accept a query such as `climate sourcecountry:france` and a timespan of `24h`, `7d` or `30d`. A bounded timeline keeps the most recent bins. Leave five seconds between attempts, including the initial connection check. Coverage reflects GDELT’s monitored sources. Follow the publisher links to verify reports.
