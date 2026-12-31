import { ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
    ArrayNotEmpty,
    ArrayUnique,
    IsArray,
    IsEnum,
    IsOptional,
    IsString,
    Length,
} from "class-validator";
import {
    REPORT_AUTHOR_MESSAGE_MAX_LENGTH,
    ReportContentAction,
    ReportProfileField,
    ReportUserAction,
} from "../report.constants";

export class HandleReportRequestDto {
    @IsEnum(ReportContentAction)
    contentAction: ReportContentAction;

    @IsEnum(ReportUserAction)
    userAction: ReportUserAction;

    @ApiPropertyOptional({
        enum: ReportProfileField,
        isArray: true,
        description:
            "Profile parts to clear. Required when removing from a reported profile, rejected otherwise.",
    })
    @IsOptional()
    @IsArray()
    @ArrayNotEmpty()
    @ArrayUnique()
    @IsEnum(ReportProfileField, { each: true })
    profileFields?: ReportProfileField[];

    @ApiPropertyOptional({
        maxLength: REPORT_AUTHOR_MESSAGE_MAX_LENGTH,
        description:
            "Plain text shown to the author in the moderation notification. Rejected for a dismissal, which sends none.",
    })
    @IsOptional()
    @Transform(({ value }) =>
        typeof value === "string" ? value.trim() : value,
    )
    @IsString()
    @Length(1, REPORT_AUTHOR_MESSAGE_MAX_LENGTH)
    authorMessage?: string;
}
