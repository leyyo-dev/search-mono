# Later phases

- [1][acc] Run the **Algolia suite**: not run yet; no account here. Run it with
  `SEARCH_ALGOLIA_APP_ID` and `SEARCH_ALGOLIA_API_KEY`.
- [2][acc] Run the **Azure AI Search suite**: not run yet; no service here and no emulator. Run it
  with `SEARCH_AZURE_ENDPOINT` and `SEARCH_AZURE_API_KEY`.
- [4][low] Add **highlights and snippets** of the matched words.
- [9][low] Add **languages**: an analyzer, stop words and stemming per index or field.
- [10][low] Add **synonyms, ranking rules, typo settings** through a common shape; through
  `native` until then.
- [11][low] Support **nested fields** (`address.city`).
