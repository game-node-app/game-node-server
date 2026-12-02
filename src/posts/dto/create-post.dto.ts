import { IsNotEmpty, IsNumber, IsString, MaxLength } from "class-validator";
import { MAX_USER_HTML_LENGTH } from "../../utils/request-bounds";

export class CreatePostDto {
    @IsNotEmpty()
    @IsString()
    @MaxLength(MAX_USER_HTML_LENGTH)
    content: string;
    @IsNotEmpty()
    @IsNumber()
    gameId: number;
}
