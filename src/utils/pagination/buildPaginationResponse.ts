import { BaseFindDto } from "../base-find.dto";
import {
    CursorPaginationResponseDto,
    PaginationInfo,
    PaginationResponseDto,
} from "./pagination-response.dto";
import { mixin } from "@nestjs/common";
import type { ObjectLiteral } from "typeorm";
import { ApiProperty } from "@nestjs/swagger";
import { BaseCursorFindDto } from "../base-cursor-find.dto";
import type { TPaginationData } from "./pagination-response.dto";
import type { Type } from "@nestjs/common";
import type { ApiPropertyOptions } from "@nestjs/swagger";

/**
 * Builds pagination data from a 'paginable' data array and a DTO.
 * @param data
 * @param dto
 */
export function buildPaginationResponse<T>(
    data: TPaginationData<T>,
    dto?: BaseFindDto<T>,
): PaginationResponseDto<T> {
    // Best-effort runtime check to ensure that data is an array with two elements.
    if (
        Array.isArray(data) &&
        data.length === 2 &&
        typeof data[1] === "number"
    ) {
        const [results, total] = data;
        const limit = dto?.limit || 20;
        const offset = dto?.offset || 0;

        let totalPages = 1;
        if (total > 0) {
            totalPages = Math.ceil(total / limit);
        }
        const hasNextPage = offset + limit < total;
        return {
            data: results,
            pagination: {
                totalItems: total,
                totalPages,
                hasNextPage,
            },
        };
    }

    throw new Error(
        `Pagination data must be an tuple of an array and a number. 
        Got: ${JSON.stringify(data)} for DTO: ${JSON.stringify(dto)}`,
    );
}

export function buildCursorPaginationResponse<T>(
    data: TPaginationData<T>,
    dto?: BaseCursorFindDto,
): CursorPaginationResponseDto {
    // Best-effort runtime check to ensure that data is an array with two elements.
    if (Array.isArray(data) && data.length === 2) {
        const [results, fetched] = data;

        // Cursor pages fetch `limit + 1` rows, so the second tuple value is the
        // fetched count: one more than the page means another page exists.
        const hasNextPage = fetched > results.length;
        return {
            data: results,
            pagination: {
                hasNextPage,
            },
        };
    }

    throw new Error(
        `Pagination data must be an tuple of an array and a number. 
        Got: ${JSON.stringify(data)} for DTO: ${JSON.stringify(dto)}`,
    );
}

/**
 * Shorthand mixin that receives a Typeorm entity and builds a DTO with pagination info associated.
 * @usage MyEntityDto extends withPaginationResponse(MyEntity)
 * @param Base
 * @param options
 */
export function withPaginationResponse<TBase extends Type<ObjectLiteral> = any>(
    Base: TBase,
    options?: ApiPropertyOptions,
) {
    class RedeclaredPaginationResponseDto {
        @ApiProperty({
            type: Base,
            isArray: true,
            ...options,
        })
        data: TBase[];
        pagination: PaginationInfo;
    }

    return mixin(RedeclaredPaginationResponseDto);
}
