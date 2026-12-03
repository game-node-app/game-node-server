export interface AmazonRegistration {
    accountId: string;
    displayName?: string;
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    deviceSerial?: string;
}

export interface AmazonRefreshedToken {
    accessToken: string;
    refreshToken?: string;
    expiresIn: number;
}

export interface AmazonEntitlement {
    productId: string;
    title?: string;
}

export interface AmazonEntitlementPage {
    entitlements: AmazonEntitlement[];
    nextToken?: string;
}

/** Access token and device serial read from the same stored credential generation. */
export interface AmazonSession {
    accessToken: string;
    serial: string;
}
