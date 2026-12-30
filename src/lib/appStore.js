// The App Store listing, in one place: the homepage link, the forced-update
// screen (src/App.jsx) and GET /api/version (api/server.js) all use this id.
// The id used before (6743539498) returns 404.
export const IOS_APP_ID = '6761503098'

/** The listing as linked from the website. */
export const IOS_APP_STORE_PAGE = `https://apps.apple.com/us/app/capitolkey/id${IOS_APP_ID}`

/** No country in the path: Apple sends each device to its own storefront. */
export const IOS_APP_STORE_UPDATE_URL = `https://apps.apple.com/app/capitolkey/id${IOS_APP_ID}`
