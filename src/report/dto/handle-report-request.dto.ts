import { ReportContentAction, ReportUserAction } from "../report.constants";
import { IsEnum } from "class-validator";

export class HandleReportRequestDto {
    @IsEnum(ReportContentAction)
    contentAction: ReportContentAction;

    @IsEnum(ReportUserAction)
    userAction: ReportUserAction;
}
