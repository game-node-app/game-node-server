import { EConnectionType } from "../connection/connections.constants";
import { EImporterSource } from "./importer.constants";

export const connectionToImporterSource = (connectionType: EConnectionType) => {
    switch (connectionType) {
        case EConnectionType.STEAM:
            return EImporterSource.STEAM;
        case EConnectionType.PSN:
            return EImporterSource.PSN;
        case EConnectionType.XBOX:
            return EImporterSource.XBOX;
        case EConnectionType.EPIC_GAMES:
            return EImporterSource.EPIC_GAMES;
        case EConnectionType.GOG:
            return EImporterSource.GOG;
        case EConnectionType.NINTENDO:
            return EImporterSource.NINTENDO;
        case EConnectionType.AMAZON_GAMES:
            return EImporterSource.AMAZON_GAMES;
        case EConnectionType.RETROACHIEVEMENTS:
            return EImporterSource.RETROACHIEVEMENTS;
    }
};

export const importerToConnectionSource = (
    source: EImporterSource,
): EConnectionType => {
    switch (source) {
        case EImporterSource.STEAM:
            return EConnectionType.STEAM;
        case EImporterSource.PSN:
            return EConnectionType.PSN;
        case EImporterSource.XBOX:
            return EConnectionType.XBOX;
        case EImporterSource.EPIC_GAMES:
            return EConnectionType.EPIC_GAMES;
        case EImporterSource.GOG:
            return EConnectionType.GOG;
        case EImporterSource.NINTENDO:
            return EConnectionType.NINTENDO;
        case EImporterSource.AMAZON_GAMES:
            return EConnectionType.AMAZON_GAMES;
        case EImporterSource.RETROACHIEVEMENTS:
            return EConnectionType.RETROACHIEVEMENTS;
    }
};
