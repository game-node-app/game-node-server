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
